import "server-only";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, notFound, validationFailed } from "@/server/errors";
import { responseTargetsInTx } from "./priority";
import { responseState } from "./priority-rules";
import {
  canCheckEffectiveness,
  closureBlockers,
  containmentSchema,
  effectivenessSchema,
  needsClosureApproval,
  rcaDetail,
  rcaSchema,
} from "./capa-rules";
import { isOverdue, statusAfterActionAdded } from "./rules";
import { actionSchema, investigateSchema, nonConformanceSchema, noteSchema } from "./schemas";
import { branchScope, loadBranch, openNonConformanceInTx, requireAnywhere } from "./service";

/**
 * Non-conformances and corrective actions (DECISIONS.md ADR-035):
 * OPEN → INVESTIGATING → ACTION_PLANNED → CLOSED. Actions are done by one
 * person and verified by another; a non-conformance closes only when every
 * action is verified.
 */

async function lockNc(tx: Tx, ctx: TenantContext, ncId: string) {
  await tx.$queryRaw`
    SELECT "id" FROM "non_conformances"
    WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${ncId}::uuid
    FOR UPDATE`;
  const nc = await tx.nonConformance.findFirst({
    where: { organizationId: ctx.organizationId, id: ncId },
    include: { actions: true, branch: { select: { timeZone: true } } },
  });
  if (!nc || !hasPermission(ctx.grants, "foodsafety.view", { branchId: nc.branchId }))
    throw notFound("Non-conformance");
  assertPermission(ctx.grants, "foodsafety.manage", { branchId: nc.branchId });
  if (nc.status === "CLOSED")
    throw businessRuleViolation("NC_CLOSED", "The non-conformance is closed");
  return nc;
}

async function audit(
  tx: Tx,
  ctx: TenantContext,
  nc: { id: string; number: string },
  action: string,
  changes: Record<string, unknown> = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `non_conformance.${action}`,
    entityType: "non_conformance",
    entityId: nc.id,
    changes: { number: nc.number, ...changes },
  });
}

export async function raiseNonConformance(ctx: TenantContext, rawInput: unknown) {
  const parsed = nonConformanceSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const branch = await loadBranch(tx, ctx, parsed.data.branchId, "foodsafety.record");
    return openNonConformanceInTx(tx, ctx, {
      ...parsed.data,
      timeZone: branch.timeZone,
      source: "MANUAL",
    });
  });
}

export async function startInvestigation(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = investigateSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        rootCause: parsed.data.rootCause,
        status: nc.status === "OPEN" ? "INVESTIGATING" : nc.status,
      },
    });
    await audit(tx, ctx, nc, "root_cause", parsed.data);
  });
}

export async function addCorrectiveAction(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = actionSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const input = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    if (input.ownerUserId) {
      const member = await tx.organizationMembership.findFirst({
        where: { organizationId: ctx.organizationId, userId: input.ownerUserId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!member)
        throw businessRuleViolation("OWNER_NOT_MEMBER", "Choose an active member", {
          field: "ownerUserId",
        });
    }
    const action = await tx.correctiveAction.create({
      data: {
        organizationId: ctx.organizationId,
        nonConformanceId: nc.id,
        description: input.description,
        kind: input.kind,
        ownerUserId: input.ownerUserId ?? null,
        dueOn: input.dueOn ? new Date(`${input.dueOn}T00:00:00Z`) : null,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await tx.nonConformance.update({
      where: { id: nc.id },
      // A new action means the earlier effectiveness check and closure request no longer hold (ADR-302).
      data: { status: statusAfterActionAdded(nc.status), ...RESET_CHECK, ...NO_REQUEST },
    });
    await audit(tx, ctx, nc, "action_added", { actionId: action.id, ...input });
  });
}

async function lockAction(tx: Tx, ctx: TenantContext, ncId: string, actionId: string) {
  const nc = await lockNc(tx, ctx, ncId);
  const action = nc.actions.find((a) => a.id === actionId);
  if (!action) throw notFound("Corrective action");
  return { nc, action };
}

export async function completeAction(
  ctx: TenantContext,
  ncId: string,
  actionId: string,
  rawInput: unknown,
) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const { nc, action } = await lockAction(tx, ctx, ncId, actionId);
    if (action.status !== "OPEN")
      throw businessRuleViolation("ACTION_STATUS", "The action is not open");
    await tx.correctiveAction.update({
      where: { id: action.id },
      data: {
        status: "DONE",
        doneAt: new Date(),
        doneByUserId: ctx.userId,
        doneNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, nc, "action_done", { actionId, note: parsed.data.note });
  });
}

/** Verification by someone other than the person who did the action. */
export async function verifyAction(
  ctx: TenantContext,
  ncId: string,
  actionId: string,
  rawInput: unknown,
) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const { nc, action } = await lockAction(tx, ctx, ncId, actionId);
    if (action.status !== "DONE")
      throw businessRuleViolation("ACTION_STATUS", "The action is not done yet");
    if (action.doneByUserId === ctx.userId)
      throw businessRuleViolation(
        "SELF_VERIFICATION_NOT_ALLOWED",
        "Someone else must verify this action",
      );
    await tx.correctiveAction.update({
      where: { id: action.id },
      data: {
        status: "VERIFIED",
        verifiedAt: new Date(),
        verifiedByUserId: ctx.userId,
        verifyNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, nc, "action_verified", { actionId, note: parsed.data.note });
  });
}

const RESET_CHECK = {
  effectivenessResult: null,
  effectivenessNote: null,
  effectivenessCheckedAt: null,
  effectivenessCheckedById: null,
};
const NO_REQUEST = {
  closureRequestedAt: null,
  closureRequestedByUserId: null,
  closureRequestNote: null,
};

/** Every reason the issue can't close yet, as one error (ADR-302). */
function assertClosable(nc: Parameters<typeof closureBlockers>[0]) {
  const blockers = closureBlockers(nc);
  if (blockers.length === 0) return;
  if (blockers.length === 1 && blockers[0] === "ACTIONS_NOT_VERIFIED")
    throw businessRuleViolation(
      "NC_ACTIONS_NOT_VERIFIED",
      "Every corrective action must be verified first",
    );
  throw businessRuleViolation("NC_CAPA_INCOMPLETE", "The CAPA record is not complete", {
    blockers,
  });
}

export async function closeNonConformance(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    assertClosable(nc);
    // A P1 is closed only by a second person approving a closure request (ADR-302).
    if (needsClosureApproval(nc.severity))
      throw businessRuleViolation(
        "NC_CLOSURE_NEEDS_APPROVAL",
        "A critical issue is closed by a second person approving the closure request",
      );
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        status: "CLOSED",
        closedAt: new Date(),
        closedByUserId: ctx.userId,
        closeNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, nc, "closed", { note: parsed.data.note });
  });
}

// ─── CAPA record (ADR-302) ───

/** What was done at once to contain the issue (hold, segregate, stop use). */
export async function recordContainment(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = containmentSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        containment: parsed.data.containment,
        containedAt: new Date(),
        containedByUserId: ctx.userId,
        // Containing an issue is responding to it (ADR-301).
        status: nc.status === "OPEN" ? "INVESTIGATING" : nc.status,
      },
    });
    await audit(tx, ctx, nc, "contained", parsed.data);
  });
}

/** The root-cause analysis, by its method, and the root cause it led to. */
export async function recordRootCauseAnalysis(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = rcaSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    const detail = rcaDetail(parsed.data);
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        rootCause: parsed.data.rootCause,
        rcaMethod: parsed.data.method,
        rcaDetail: detail,
        status: nc.status === "OPEN" ? "INVESTIGATING" : nc.status,
      },
    });
    await audit(tx, ctx, nc, "root_cause_analysis", {
      method: parsed.data.method,
      rootCause: parsed.data.rootCause,
      detail,
    });
  });
}

/**
 * Once every action is verified: did it work? Not effective sends the issue
 * back to investigation, for new actions.
 */
export async function recordEffectiveness(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = effectivenessSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    if (!canCheckEffectiveness(nc.actions))
      throw businessRuleViolation(
        "EFFECTIVENESS_TOO_EARLY",
        "Verify every action before checking that they worked",
      );
    const effective = parsed.data.result === "EFFECTIVE";
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        effectivenessResult: parsed.data.result,
        effectivenessNote: parsed.data.note,
        effectivenessCheckedAt: new Date(),
        effectivenessCheckedById: ctx.userId,
        ...(effective ? {} : { status: "INVESTIGATING" as const, ...NO_REQUEST }),
      },
    });
    await audit(tx, ctx, nc, "effectiveness_checked", parsed.data);
  });
}

/** A P1 with a complete record asks a second person to approve closing it. */
export async function requestClosure(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    if (!needsClosureApproval(nc.severity))
      throw businessRuleViolation("NC_CLOSE_DIRECTLY", "Close this issue directly");
    if (nc.closureRequestedAt)
      throw businessRuleViolation("NC_CLOSURE_REQUESTED", "Closure was already requested");
    assertClosable(nc);
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        closureRequestedAt: new Date(),
        closureRequestedByUserId: ctx.userId,
        closureRequestNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, nc, "closure_requested", { note: parsed.data.note });
    const to = (await membersWithGrantsInTx(tx, ctx.organizationId))
      .filter(
        (m) =>
          m.userId !== ctx.userId &&
          hasPermission(m.grants, "foodsafety.manage", { branchId: nc.branchId }),
      )
      .map((m) => m.userId);
    await notifyInTx(tx, ctx.organizationId, to, {
      kind: "NC_CLOSURE_REQUESTED",
      params: { number: nc.number, title: nc.title.slice(0, 120) },
      entityType: "non_conformance",
      entityId: nc.id,
      link: `food-safety/non-conformances/${nc.id}`,
      dedupeKey: `nc-closure:${nc.id}:${Date.now()}`,
    });
  });
}

/** A second person approves the closure of a P1, which closes it. */
export async function approveClosure(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    if (!nc.closureRequestedAt)
      throw businessRuleViolation("NC_NO_CLOSURE_REQUEST", "Closure has not been requested");
    if (nc.closureRequestedByUserId === ctx.userId)
      throw businessRuleViolation(
        "SELF_APPROVAL_NOT_ALLOWED",
        "Someone else must approve closing this issue",
      );
    assertClosable(nc);
    await tx.nonConformance.update({
      where: { id: nc.id },
      data: {
        status: "CLOSED",
        closedAt: new Date(),
        closedByUserId: ctx.userId,
        closeNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, nc, "closed", {
      note: parsed.data.note,
      requestedBy: nc.closureRequestedByUserId,
      approved: true,
    });
  });
}

/** The request is withdrawn or sent back, with the reason; the issue stays open. */
export async function returnClosure(ctx: TenantContext, ncId: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await lockNc(tx, ctx, ncId);
    if (!nc.closureRequestedAt)
      throw businessRuleViolation("NC_NO_CLOSURE_REQUEST", "Closure has not been requested");
    await tx.nonConformance.update({ where: { id: nc.id }, data: NO_REQUEST });
    await audit(tx, ctx, nc, "closure_returned", { note: parsed.data.note });
  });
}

export async function listNonConformances(ctx: TenantContext, options: { open?: boolean } = {}) {
  requireAnywhere(ctx, "foodsafety.view");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const rows = await tx.nonConformance.findMany({
      where: {
        organizationId: ctx.organizationId,
        ...branchScope(ctx),
        ...(options.open ? { status: { not: "CLOSED" } } : {}),
      },
      include: {
        branch: { select: { code: true, timeZone: true } },
        actions: { select: { status: true, dueOn: true } },
      },
      orderBy: { raisedAt: "desc" },
      take: 200,
    });
    const targets = await responseTargetsInTx(tx, ctx.organizationId);
    const now = new Date();
    return rows.map((r) => {
      const today = businessDate(r.branch.timeZone ?? ctx.timeZone);
      return {
        ...r,
        // Priority and where it stands against its response targets (ADR-301).
        response: responseState(r, targets, now),
        overdue: r.actions.filter((a) =>
          isOverdue(a.dueOn?.toISOString().slice(0, 10) ?? null, a.status, today),
        ).length,
        openActions: r.actions.filter((a) => a.status !== "VERIFIED").length,
      };
    });
  });
}

export async function getNonConformance(ctx: TenantContext, ncId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const nc = await tx.nonConformance.findFirst({
      where: { organizationId: ctx.organizationId, id: ncId },
      include: {
        branch: { select: { id: true, code: true, name: true, timeZone: true } },
        actions: { orderBy: { createdAt: "asc" } },
        records: { select: { id: true, type: true, valueCelsius: true, recordedAt: true } },
        runs: { select: { id: true, completedAt: true, template: { select: { name: true } } } },
      },
    });
    if (!nc || !hasPermission(ctx.grants, "foodsafety.view", { branchId: nc.branchId }))
      throw notFound("Non-conformance");
    const ids = new Set<string>([nc.raisedByUserId]);
    for (const id of [
      nc.closedByUserId,
      nc.containedByUserId,
      nc.effectivenessCheckedById,
      nc.closureRequestedByUserId,
    ])
      if (id) ids.add(id);
    for (const a of nc.actions)
      for (const id of [a.ownerUserId, a.doneByUserId, a.verifiedByUserId]) if (id) ids.add(id);
    const users = await tx.user.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    });
    const name = (id: string | null) =>
      id ? (users.find((u) => u.id === id)?.name ?? null) : null;
    const members = await tx.organizationMembership.findMany({
      where: { organizationId: ctx.organizationId, status: "ACTIVE" },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { user: { name: "asc" } },
    });
    const today = businessDate(nc.branch.timeZone ?? ctx.timeZone);
    const manage =
      nc.status !== "CLOSED" &&
      hasPermission(ctx.grants, "foodsafety.manage", { branchId: nc.branchId });
    const targets = await responseTargetsInTx(tx, ctx.organizationId);
    const blockers = closureBlockers(nc);
    const approvalNeeded = needsClosureApproval(nc.severity);
    return {
      ...nc,
      response: responseState(nc, targets, new Date()),
      names: {
        raisedBy: name(nc.raisedByUserId),
        closedBy: name(nc.closedByUserId),
        containedBy: name(nc.containedByUserId),
        checkedBy: name(nc.effectivenessCheckedById),
        requestedBy: name(nc.closureRequestedByUserId),
      },
      actions: nc.actions.map((a) => ({
        ...a,
        owner: name(a.ownerUserId),
        doneBy: name(a.doneByUserId),
        verifiedBy: name(a.verifiedByUserId),
        overdue: isOverdue(a.dueOn?.toISOString().slice(0, 10) ?? null, a.status, today),
        canVerify: manage && a.status === "DONE" && a.doneByUserId !== ctx.userId,
      })),
      members: members.map((m) => ({ id: m.userId, name: m.user.name })),
      // The CAPA record (ADR-302): what still blocks closing, and who may do what.
      blockers,
      approvalNeeded,
      can: {
        manage,
        close: manage && !approvalNeeded && blockers.length === 0,
        checkEffectiveness: manage && canCheckEffectiveness(nc.actions),
        requestClosure: manage && approvalNeeded && blockers.length === 0 && !nc.closureRequestedAt,
        approveClosure:
          manage && nc.closureRequestedAt !== null && nc.closureRequestedByUserId !== ctx.userId,
        returnClosure: manage && nc.closureRequestedAt !== null,
      },
    };
  });
}
