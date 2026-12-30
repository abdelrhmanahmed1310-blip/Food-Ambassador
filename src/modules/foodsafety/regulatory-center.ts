import "server-only";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { LabelContent } from "@/modules/nutrition/service";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { labelCheckResultsInTx } from "./label-checks";
import {
  actionSchema,
  closeSchema,
  coverage,
  findGaps,
  matches,
  scopeOf,
  searchSchema,
  type LibraryRow,
} from "./regulatory-center-rules";
import { verificationState } from "./requirement-rules";

/**
 * Regulatory Intelligence Center (DECISIONS.md ADR-317): one page over the
 * organization's own requirements library (ADR-310) — what is in scope,
 * how much is verified, a search, the gaps, and the action plan that closes
 * them. It never decides what a law requires, and it does not watch
 * authorities' publications: that needs an outside regulatory feed, which is
 * not connected.
 */

export const canSeeRegulatoryCenter = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "foodsafety.view");
const canManage = (ctx: TenantContext) => hasPermission(ctx.grants, "foodsafety.manage");

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Labels in use or waiting for review that fail each verified requirement's checks. */
async function failingLabelsInTx(tx: Tx, ctx: TenantContext) {
  const labels = await tx.recipeLabel.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { in: ["APPROVED", "PENDING_REVIEW"] },
      supersededAt: null,
    },
    select: { content: true },
    take: 300,
  });
  const failing = new Map<string, number>();
  for (const l of labels) {
    const checks = await labelCheckResultsInTx(tx, ctx, l.content as unknown as LabelContent);
    for (const id of new Set(
      checks.filter((c) => c.outcome === "FAIL").map((c) => c.requirement.id),
    ))
      failing.set(id, (failing.get(id) ?? 0) + 1);
  }
  return failing;
}

export async function regulatoryCenter(ctx: TenantContext, rawSearch: unknown = {}) {
  if (!canSeeRegulatoryCenter(ctx)) throw forbidden();
  const search = searchSchema.parse(rawSearch ?? {});
  const org = ctx.organizationId;
  const today = businessDate(ctx.timeZone);
  return withTenantTx(org, async (tx) => {
    const [reqs, companies, branches, actions, changes] = await Promise.all([
      tx.regulatoryRequirement.findMany({
        where: { organizationId: org, status: { not: "RETIRED" } },
        include: { _count: { select: { links: true } } },
        orderBy: [{ jurisdiction: "asc" }, { code: "asc" }],
      }),
      tx.company.findMany({ where: { organizationId: org }, select: { country: true } }),
      tx.branch.findMany({
        where: { organizationId: org, archivedAt: null },
        select: { country: true },
      }),
      tx.complianceAction.findMany({
        where: {
          organizationId: org,
          OR: [{ status: "OPEN" }, { closedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }],
        },
        include: { requirement: { select: { code: true, title: true } } },
        orderBy: [{ status: "desc" }, { dueOn: "asc" }],
      }),
      tx.auditEvent.findMany({
        where: {
          organizationId: org,
          entityType: "regulatory_requirement",
          occurredAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
        },
        orderBy: { occurredAt: "desc" },
        take: 20,
        select: { id: true, action: true, actorUserId: true, occurredAt: true, changes: true },
      }),
    ]);
    const rows = reqs.map((r) => ({
      ...r,
      state: verificationState(r.status, day(r.reviewDueOn), today),
      links: r._count.links,
    }));
    const scope = scopeOf([...companies.map((c) => c.country), ...branches.map((b) => b.country)]);
    const library: LibraryRow[] = rows;
    const gaps = findGaps(scope, library, await failingLabelsInTx(tx, ctx));
    const open = actions.filter((a) => a.status === "OPEN");
    const userIds = [
      ...new Set(
        [...actions.flatMap((a) => [a.ownerUserId]), ...changes.map((c) => c.actorUserId)].filter(
          (x): x is string => Boolean(x),
        ),
      ),
    ];
    const users = await tx.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true },
    });
    const name = (id: string | null) =>
      id ? (users.find((u) => u.id === id)?.name ?? null) : null;
    const results = rows.filter(
      (r) =>
        matches(r, search.q) &&
        (!search.jurisdiction || r.jurisdiction === search.jurisdiction) &&
        (!search.category || r.category === search.category) &&
        (!search.state || r.state === search.state),
    );
    return {
      today,
      search,
      scope,
      coverage: coverage(scope, library),
      results: results.map((r) => ({
        id: r.id,
        code: r.code,
        jurisdiction: r.jurisdiction,
        authority: r.authority,
        category: r.category,
        title: r.title,
        sourceTitle: r.sourceTitle,
        sourceReference: r.sourceReference,
        effectiveOn: day(r.effectiveOn),
        verifiedOn: day(r.verifiedAt),
        reviewDueOn: day(r.reviewDueOn),
        limitations: r.limitations,
        state: r.state,
      })),
      // A gap already in the plan points to its action instead of offering a new one.
      gaps: gaps.map((g) => ({
        ...g,
        action:
          open.find(
            (a) =>
              a.gap === g.gap &&
              a.jurisdiction === g.jurisdiction &&
              (a.requirementId ?? null) === (g.requirement?.id ?? null),
          )?.id ?? null,
      })),
      actions: actions.map((a) => ({
        id: a.id,
        title: a.title,
        gap: a.gap,
        jurisdiction: a.jurisdiction,
        requirement: a.requirement,
        requirementId: a.requirementId,
        owner: name(a.ownerUserId),
        dueOn: day(a.dueOn)!,
        overdue: a.status === "OPEN" && day(a.dueOn)! < today,
        status: a.status,
        outcomeNote: a.outcomeNote,
      })),
      changes: changes.map((c) => ({
        id: c.id,
        action: c.action.replace(/^requirement\./, ""),
        code: (c.changes as { code?: string } | null)?.code ?? null,
        by: name(c.actorUserId),
        at: c.occurredAt,
      })),
      can: { manage: canManage(ctx) },
    };
  });
}

/** People who may own an action: active members who manage food safety. */
export async function actionOwners(ctx: TenantContext) {
  if (!canManage(ctx)) return [];
  return withTenantTx(ctx.organizationId, async (tx) => {
    const ids = (await membersWithGrantsInTx(tx, ctx.organizationId))
      .filter((m) => hasPermission(m.grants, "foodsafety.manage"))
      .map((m) => m.userId);
    return tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
  });
}

/** Add a step to the compliance action plan. */
export async function createComplianceAction(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  if (v.dueOn < businessDate(ctx.timeZone))
    throw businessRuleViolation("ACTION_DUE_IN_PAST", "The due date has passed", {
      field: "dueOn",
    });
  return withTenantTx(ctx.organizationId, async (tx) => {
    if (v.requirementId) {
      const id = uuidSchema.safeParse(v.requirementId);
      const r = id.success
        ? await tx.regulatoryRequirement.findFirst({
            where: { organizationId: ctx.organizationId, id: id.data },
            select: { id: true },
          })
        : null;
      if (!r) throw notFound("Requirement");
    }
    if (v.ownerUserId) {
      const owners = (await membersWithGrantsInTx(tx, ctx.organizationId)).filter((m) =>
        hasPermission(m.grants, "foodsafety.manage"),
      );
      if (!owners.some((m) => m.userId === v.ownerUserId))
        throw businessRuleViolation(
          "ACTION_OWNER_INVALID",
          "Choose someone who manages food safety",
          {
            field: "ownerUserId",
          },
        );
    }
    const a = await tx.complianceAction.create({
      data: {
        organizationId: ctx.organizationId,
        requirementId: v.requirementId,
        jurisdiction: v.jurisdiction,
        gap: v.gap,
        title: v.title,
        ownerUserId: v.ownerUserId,
        dueOn: new Date(`${v.dueOn}T00:00:00Z`),
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "compliance_action.created",
      entityType: "compliance_action",
      entityId: a.id,
      changes: {
        gap: v.gap,
        jurisdiction: v.jurisdiction,
        dueOn: v.dueOn,
        ownerUserId: v.ownerUserId,
      },
    });
    if (v.ownerUserId && v.ownerUserId !== ctx.userId)
      await notifyInTx(tx, ctx.organizationId, [v.ownerUserId], {
        kind: "COMPLIANCE_ACTION_ASSIGNED",
        params: { title: v.title, due: v.dueOn },
        entityType: "compliance_action",
        entityId: a.id,
        link: "food-safety/regulatory",
      });
    return { id: a.id };
  });
}

/** Close a step as done or cancelled, saying how. */
export async function closeComplianceAction(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = closeSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const actionId = uuidSchema.safeParse(id);
  if (!actionId.success) throw notFound("Action");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const a = await tx.complianceAction.findFirst({
      where: { organizationId: ctx.organizationId, id: actionId.data },
    });
    if (!a) throw notFound("Action");
    if (a.status !== "OPEN")
      throw businessRuleViolation("ACTION_CLOSED", "The action is already closed");
    await tx.complianceAction.update({
      where: { id: a.id },
      data: {
        status: parsed.data.outcome,
        outcomeNote: parsed.data.note,
        closedAt: new Date(),
        closedByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: `compliance_action.${parsed.data.outcome === "DONE" ? "done" : "cancelled"}`,
      entityType: "compliance_action",
      entityId: a.id,
      changes: { note: parsed.data.note },
    });
  });
}

/** Default due date offered for a new action: two weeks from today. */
export const defaultDueOn = (ctx: TenantContext) => addDays(businessDate(ctx.timeZone), 14);

/**
 * Tell the other food safety managers that a verified requirement changed
 * back to draft or was retired, so labels, checks and actions that relied on
 * it are looked at again.
 */
export async function notifyRequirementChangedInTx(
  tx: Tx,
  ctx: TenantContext,
  r: { id: string; code: string },
  change: "EDITED" | "RETIRED",
) {
  const managers = (await membersWithGrantsInTx(tx, ctx.organizationId))
    .filter((m) => m.userId !== ctx.userId && hasPermission(m.grants, "foodsafety.manage"))
    .map((m) => m.userId);
  if (managers.length === 0) return 0;
  return notifyInTx(tx, ctx.organizationId, managers, {
    kind: "REQUIREMENT_CHANGED",
    params: { code: r.code, change },
    entityType: "regulatory_requirement",
    entityId: r.id,
    link: `food-safety/requirements/${r.id}`,
  });
}
