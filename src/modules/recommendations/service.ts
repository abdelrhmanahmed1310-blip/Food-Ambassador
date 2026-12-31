import "server-only";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { canSeeAgents } from "@/modules/agents/service";
import { agentsOverview } from "@/modules/agents/overview";
import { attentionItems } from "@/modules/analytics/attention";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
import { nextDocumentNumber } from "@/modules/inventory/posting";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import {
  cancelSchema,
  decisionSchema,
  effectivenessSchema,
  recommendationSchema,
  stage,
  taskSchema,
} from "./rules";

/**
 * Recommendations and the Tasks & Approvals inbox (DECISIONS.md ADR-323).
 * A recommendation moves from proposal to approval (by someone other than
 * its author), implementation through tasks, and an effectiveness check.
 * Nothing in it acts on the business by itself: people carry out the tasks.
 */

/** Managers propose; owners and administrators decide and verify. */
export const canPropose = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "org.settings.manage") ||
  holdsAnyGrant(ctx.grants, "foodsafety.manage") ||
  holdsAnyGrant(ctx.grants, "budgets.manage");
export const canDecide = (ctx: TenantContext) => hasPermission(ctx.grants, "org.settings.manage");

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

async function audit(
  tx: Tx,
  ctx: TenantContext,
  id: string,
  action: string,
  changes: Record<string, unknown> = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `recommendation.${action}`,
    entityType: "recommendation",
    entityId: id,
    changes,
  });
}

async function deciders(tx: Tx, ctx: TenantContext) {
  return (await membersWithGrantsInTx(tx, ctx.organizationId))
    .filter((m) => hasPermission(m.grants, "org.settings.manage"))
    .map((m) => m.userId);
}

async function assertMember(tx: Tx, ctx: TenantContext, userId: string, field: string) {
  const members = await membersWithGrantsInTx(tx, ctx.organizationId);
  if (!members.some((m) => m.userId === userId))
    throw businessRuleViolation("OWNER_NOT_MEMBER", "Choose an active member of the organization", {
      field,
    });
}

async function load(tx: Tx, ctx: TenantContext, id: string) {
  const parsed = uuidSchema.safeParse(id);
  const r = parsed.success
    ? await tx.recommendation.findFirst({
        where: { organizationId: ctx.organizationId, id: parsed.data },
      })
    : null;
  if (!r) throw notFound("Recommendation");
  return r;
}

export async function createRecommendation(ctx: TenantContext, raw: unknown) {
  if (!canPropose(ctx)) throw forbidden();
  const parsed = recommendationSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    if (v.ownerUserId) await assertMember(tx, ctx, v.ownerUserId, "ownerUserId");
    const year = Number(businessDate(ctx.timeZone).slice(0, 4));
    const number = await nextDocumentNumber(tx, ctx.organizationId, "REC", year);
    const r = await tx.recommendation.create({
      data: {
        organizationId: ctx.organizationId,
        number,
        issue: v.issue,
        evidence: v.evidence,
        evidenceLinks: v.evidencePath
          ? [{ label: v.evidenceLabel ?? v.evidencePath, path: v.evidencePath }]
          : [],
        businessImpact: v.businessImpact,
        risk: v.risk,
        rootCause: v.rootCause ?? null,
        rootCauseHypothesis: v.rootCauseHypothesis,
        action: v.action,
        ownerUserId: v.ownerUserId,
        ownerAgent: v.ownerAgent,
        ownerRole: v.ownerRole,
        dueOn: new Date(`${v.dueOn}T00:00:00Z`),
        resources: v.resources ?? null,
        estimatedBenefit: v.estimatedBenefit,
        currency: v.estimatedBenefit === null ? null : v.currency,
        successKpi: v.successKpi,
        source: v.source,
        sourceRef: v.sourceRef ?? null,
        createdByUserId: ctx.userId,
      },
    });
    await audit(tx, ctx, r.id, "created", { number, risk: v.risk, source: v.source });
    const to = (await deciders(tx, ctx)).filter((u) => u !== ctx.userId);
    await notifyInTx(tx, ctx.organizationId, to, {
      kind: "RECOMMENDATION_APPROVAL_NEEDED",
      params: { number, issue: v.issue },
      entityType: "recommendation",
      entityId: r.id,
      link: `recommendations/${r.id}`,
    });
    return { id: r.id, number };
  });
}

/** Someone other than its author approves or rejects it, with a note. */
export async function decideRecommendation(ctx: TenantContext, id: string, raw: unknown) {
  if (!canDecide(ctx)) throw forbidden();
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    if (r.approvalStatus !== "PENDING")
      throw businessRuleViolation("REC_DECIDED", "It was already decided");
    if (r.createdByUserId === ctx.userId)
      throw businessRuleViolation("REC_SELF_APPROVAL", "Someone other than its author decides it");
    await tx.recommendation.update({
      where: { id: r.id },
      data: {
        approvalStatus: parsed.data.decision,
        decidedByUserId: ctx.userId,
        decidedAt: new Date(),
        decisionNote: parsed.data.note,
      },
    });
    await audit(tx, ctx, r.id, parsed.data.decision === "APPROVED" ? "approved" : "rejected", {
      note: parsed.data.note,
    });
    if (parsed.data.decision === "APPROVED" && r.ownerUserId && r.ownerUserId !== ctx.userId)
      await notifyInTx(tx, ctx.organizationId, [r.ownerUserId], {
        kind: "RECOMMENDATION_ASSIGNED",
        params: { number: r.number, issue: r.issue, due: day(r.dueOn)! },
        entityType: "recommendation",
        entityId: r.id,
        link: `recommendations/${r.id}`,
      });
  });
}

const canWork = (ctx: TenantContext, r: { ownerUserId: string | null }) =>
  r.ownerUserId === ctx.userId || canPropose(ctx);

/** Add a step to an approved recommendation. */
export async function addTask(ctx: TenantContext, id: string, raw: unknown) {
  const parsed = taskSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    if (!canWork(ctx, r)) throw forbidden();
    if (r.approvalStatus !== "APPROVED")
      throw businessRuleViolation("REC_NOT_APPROVED", "It needs approval first");
    if (r.implementationStatus === "DONE" || r.implementationStatus === "CANCELLED")
      throw businessRuleViolation("REC_CLOSED", "It is closed");
    await assertMember(tx, ctx, parsed.data.ownerUserId, "ownerUserId");
    const t = await tx.recommendationTask.create({
      data: {
        organizationId: ctx.organizationId,
        recommendationId: r.id,
        title: parsed.data.title,
        ownerUserId: parsed.data.ownerUserId,
        dueOn: new Date(`${parsed.data.dueOn}T00:00:00Z`),
        createdByUserId: ctx.userId,
      },
    });
    if (r.implementationStatus === "NOT_STARTED")
      await tx.recommendation.update({
        where: { id: r.id },
        data: { implementationStatus: "IN_PROGRESS" },
      });
    await audit(tx, ctx, r.id, "task_added", { task: t.id, title: t.title });
    if (parsed.data.ownerUserId !== ctx.userId)
      await notifyInTx(tx, ctx.organizationId, [parsed.data.ownerUserId], {
        kind: "TASK_ASSIGNED",
        params: { title: t.title, number: r.number, due: parsed.data.dueOn },
        entityType: "recommendation",
        entityId: r.id,
        link: "tasks",
      });
  });
}

/** The task's owner (or a manager) marks it done. */
export async function completeTask(ctx: TenantContext, taskId: string) {
  const tid = uuidSchema.safeParse(taskId);
  if (!tid.success) throw notFound("Task");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const t = await tx.recommendationTask.findFirst({
      where: { organizationId: ctx.organizationId, id: tid.data },
    });
    if (!t) throw notFound("Task");
    if (t.ownerUserId !== ctx.userId && !canPropose(ctx)) throw forbidden();
    if (t.status === "DONE") throw businessRuleViolation("TASK_DONE", "It is already done");
    await tx.recommendationTask.update({
      where: { id: t.id },
      data: { status: "DONE", doneAt: new Date(), doneByUserId: ctx.userId },
    });
    await audit(tx, ctx, t.recommendationId, "task_done", { task: t.id });
  });
}

/** Implementation is done once every task is. */
export async function completeRecommendation(ctx: TenantContext, id: string) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    if (!canWork(ctx, r)) throw forbidden();
    if (r.approvalStatus !== "APPROVED")
      throw businessRuleViolation("REC_NOT_APPROVED", "It needs approval first");
    if (r.implementationStatus === "DONE" || r.implementationStatus === "CANCELLED")
      throw businessRuleViolation("REC_CLOSED", "It is closed");
    const open = await tx.recommendationTask.count({
      where: { organizationId: ctx.organizationId, recommendationId: r.id, status: "OPEN" },
    });
    if (open)
      throw businessRuleViolation("TASKS_OPEN", "Finish its open tasks first", { count: open });
    await tx.recommendation.update({
      where: { id: r.id },
      data: { implementationStatus: "DONE", completedAt: new Date() },
    });
    await audit(tx, ctx, r.id, "completed");
  });
}

export async function cancelRecommendation(ctx: TenantContext, id: string, raw: unknown) {
  if (!canDecide(ctx)) throw forbidden();
  const parsed = cancelSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    if (
      r.approvalStatus !== "APPROVED" ||
      r.implementationStatus === "DONE" ||
      r.implementationStatus === "CANCELLED"
    )
      throw businessRuleViolation(
        "REC_CLOSED",
        "Only an approved recommendation still in progress is cancelled",
      );
    await tx.recommendation.update({
      where: { id: r.id },
      data: {
        implementationStatus: "CANCELLED",
        decisionNote: `${r.decisionNote ?? ""}\n${parsed.data.note}`.trim(),
      },
    });
    await audit(tx, ctx, r.id, "cancelled", { note: parsed.data.note });
  });
}

/** Once done, someone other than its owner judges whether it worked, against its success measure. */
export async function verifyEffectiveness(ctx: TenantContext, id: string, raw: unknown) {
  if (!canDecide(ctx)) throw forbidden();
  const parsed = effectivenessSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    if (r.implementationStatus !== "DONE")
      throw businessRuleViolation("REC_NOT_DONE", "It is not done yet");
    if (r.effectiveness !== "PENDING")
      throw businessRuleViolation("REC_VERIFIED", "It was already verified");
    if (r.ownerUserId === ctx.userId)
      throw businessRuleViolation(
        "REC_SELF_VERIFICATION",
        "Someone other than its owner verifies it",
      );
    await tx.recommendation.update({
      where: { id: r.id },
      data: {
        effectiveness: parsed.data.effective,
        effectivenessNote: parsed.data.note,
        kpiResult: parsed.data.kpiResult ?? null,
        verifiedByUserId: ctx.userId,
        verifiedAt: new Date(),
      },
    });
    await audit(tx, ctx, r.id, "verified", { effectiveness: parsed.data.effective });
  });
}

// ─── Reading ───

export async function listRecommendations(ctx: TenantContext) {
  if (!canPropose(ctx)) throw forbidden();
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.recommendation.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: [{ createdAt: "desc" }],
      take: 200,
    }),
  );
  const today = businessDate(ctx.timeZone);
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    issue: r.issue,
    risk: r.risk,
    source: r.source,
    dueOn: day(r.dueOn)!,
    overdue: stage(r) === "IN_PROGRESS" && day(r.dueOn)! < today,
    stage: stage(r),
  }));
}

export async function getRecommendation(ctx: TenantContext, id: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const r = await load(tx, ctx, id);
    const tasks = await tx.recommendationTask.findMany({
      where: { organizationId: ctx.organizationId, recommendationId: r.id },
      orderBy: { createdAt: "asc" },
    });
    const involved =
      r.ownerUserId === ctx.userId || tasks.some((t) => t.ownerUserId === ctx.userId);
    if (!canPropose(ctx) && !involved) throw notFound("Recommendation");
    const ids = [
      r.ownerUserId,
      r.createdByUserId,
      r.decidedByUserId,
      r.verifiedByUserId,
      ...tasks.map((t) => t.ownerUserId),
    ].filter((x): x is string => Boolean(x));
    const users = await tx.user.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    const name = (u: string | null) => (u ? (users.find((x) => x.id === u)?.name ?? null) : null);
    const s = stage(r);
    const decider = canDecide(ctx);
    return {
      recommendation: {
        ...r,
        dueOn: day(r.dueOn)!,
        evidenceLinks: (r.evidenceLinks as Array<{ label: string; path: string }>) ?? [],
      },
      stage: s,
      tasks: tasks.map((t) => ({
        ...t,
        dueOn: day(t.dueOn)!,
        owner: name(t.ownerUserId),
        mine: t.ownerUserId === ctx.userId,
      })),
      names: {
        owner: name(r.ownerUserId),
        author: name(r.createdByUserId),
        decidedBy: name(r.decidedByUserId),
        verifiedBy: name(r.verifiedByUserId),
      },
      can: {
        decide: decider && s === "AWAITING_APPROVAL" && r.createdByUserId !== ctx.userId,
        work: s === "IN_PROGRESS" && (r.ownerUserId === ctx.userId || canPropose(ctx)),
        verify: decider && s === "AWAITING_VERIFICATION" && r.ownerUserId !== ctx.userId,
        cancel: decider && s === "IN_PROGRESS",
      },
    };
  });
}

/** Active members, to choose an owner from. */
export async function memberChoices(ctx: TenantContext) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const ids = (await membersWithGrantsInTx(tx, ctx.organizationId)).map((m) => m.userId);
    return tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
  });
}

/**
 * The Tasks & Approvals inbox: recommendations waiting for this person's
 * decision, check or work, their open tasks, and what waits elsewhere.
 */
export async function inbox(ctx: TenantContext) {
  const today = businessDate(ctx.timeZone);
  const decider = canDecide(ctx);
  const data = await withTenantTx(ctx.organizationId, async (tx) => {
    const [toDecide, toVerify, toImplement, tasks] = await Promise.all([
      decider
        ? tx.recommendation.findMany({
            where: {
              organizationId: ctx.organizationId,
              approvalStatus: "PENDING",
              createdByUserId: { not: ctx.userId },
            },
            orderBy: { createdAt: "asc" },
          })
        : [],
      decider
        ? tx.recommendation.findMany({
            where: {
              organizationId: ctx.organizationId,
              implementationStatus: "DONE",
              effectiveness: "PENDING",
              OR: [{ ownerUserId: null }, { ownerUserId: { not: ctx.userId } }],
            },
            orderBy: { completedAt: "asc" },
          })
        : [],
      tx.recommendation.findMany({
        where: {
          organizationId: ctx.organizationId,
          ownerUserId: ctx.userId,
          approvalStatus: "APPROVED",
          implementationStatus: { in: ["NOT_STARTED", "IN_PROGRESS"] },
        },
        orderBy: { dueOn: "asc" },
      }),
      tx.recommendationTask.findMany({
        where: { organizationId: ctx.organizationId, ownerUserId: ctx.userId, status: "OPEN" },
        include: { recommendation: { select: { id: true, number: true, issue: true } } },
        orderBy: { dueOn: "asc" },
      }),
    ]);
    return { toDecide, toVerify, toImplement, tasks };
  });
  const brief = (r: { id: string; number: string; issue: string; risk: string; dueOn: Date }) => ({
    id: r.id,
    number: r.number,
    issue: r.issue,
    risk: r.risk,
    dueOn: day(r.dueOn)!,
    overdue: day(r.dueOn)! < today,
  });
  const [attention, agents] = await Promise.all([
    attentionItems(ctx),
    canSeeAgents(ctx) ? agentsOverview(ctx) : Promise.resolve(null),
  ]);
  return {
    toDecide: data.toDecide.map(brief),
    toVerify: data.toVerify.map(brief),
    toImplement: data.toImplement.map(brief),
    tasks: data.tasks.map((t) => ({
      id: t.id,
      title: t.title,
      dueOn: day(t.dueOn)!,
      overdue: day(t.dueOn)! < today,
      recommendation: t.recommendation,
    })),
    elsewhere: {
      attention: attention.reduce((n, i) => n + i.count, 0),
      agentProposals: agents?.waiting ?? null,
    },
    can: { propose: canPropose(ctx) },
  };
}
