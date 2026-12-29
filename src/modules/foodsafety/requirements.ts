import "server-only";
import { notifyRequirementChangedInTx } from "./regulatory-center";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import {
  businessRuleViolation,
  conflict,
  forbidden,
  notFound,
  validationFailed,
} from "@/server/errors";
import {
  linkSchema,
  requirementSchema,
  retireSchema,
  VERIFIED_FIELDS,
  verificationState,
  verifySchema,
  type LinkType,
  type RequirementInput,
} from "./requirement-rules";

/**
 * The regulatory requirements library (DECISIONS.md ADR-310). Organization-wide
 * food safety managers enter requirements from sources they have read; a
 * second person verifies each against its source. Requirements are linked to
 * the documents, HACCP plans, checklists and audit templates that address
 * them, so gaps show. Nothing is shipped or written by the system.
 */

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const asDate = (d: string | undefined) => (d ? new Date(`${d}T00:00:00Z`) : null);
const canView = (ctx: TenantContext) => holdsAnyGrant(ctx.grants, "foodsafety.view");
export const canManageRequirements = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "foodsafety.manage");

async function log(
  tx: Tx,
  ctx: TenantContext,
  r: { id: string; code: string },
  action: string,
  changes: object = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `requirement.${action}`,
    entityType: "regulatory_requirement",
    entityId: r.id,
    changes: { code: r.code, ...changes },
  });
}

const data = (v: RequirementInput) => ({
  jurisdiction: v.jurisdiction,
  authority: v.authority,
  category: v.category,
  title: v.title,
  requirementText: v.requirementText,
  sourceTitle: v.sourceTitle,
  sourceReference: v.sourceReference,
  sourceUrl: v.sourceUrl ?? null,
  sourceIssuedOn: asDate(v.sourceIssuedOn),
  effectiveOn: asDate(v.effectiveOn),
  limitations: v.limitations ?? null,
});

export async function createRequirement(ctx: TenantContext, rawInput: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = requirementSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    if (
      await tx.regulatoryRequirement.count({
        where: { organizationId: ctx.organizationId, code: v.code },
      })
    )
      throw conflict("A requirement with this code exists", { field: "code", reason: "codeTaken" });
    const r = await tx.regulatoryRequirement.create({
      data: {
        organizationId: ctx.organizationId,
        code: v.code,
        ...data(v),
        createdByUserId: ctx.userId,
      },
      select: { id: true, code: true },
    });
    await log(tx, ctx, r, "created", v);
    return r;
  });
}

async function lockRequirement(tx: Tx, ctx: TenantContext, id: string) {
  assertPermission(ctx.grants, "foodsafety.manage");
  await tx.$queryRaw`SELECT 1 FROM "regulatory_requirements" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
  const r = await tx.regulatoryRequirement.findFirst({
    where: { organizationId: ctx.organizationId, id },
  });
  if (!r) throw notFound("Requirement");
  if (r.status === "RETIRED")
    throw businessRuleViolation("REQUIREMENT_RETIRED", "The requirement is retired");
  return r;
}

/**
 * Edit a requirement. A change to what it says or where it comes from makes
 * it a draft again, to be verified anew; the code never changes.
 */
export async function updateRequirement(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = requirementSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await lockRequirement(tx, ctx, id);
    const next = data(v);
    const before: Record<string, unknown> = {
      ...r,
      sourceIssuedOn: day(r.sourceIssuedOn),
      effectiveOn: day(r.effectiveOn),
    };
    const after: Record<string, unknown> = {
      ...next,
      sourceIssuedOn: day(next.sourceIssuedOn),
      effectiveOn: day(next.effectiveOn),
    };
    const changed = VERIFIED_FIELDS.filter((f) => (before[f] ?? null) !== (after[f] ?? null));
    if (changed.length === 0) return;
    await tx.regulatoryRequirement.update({
      where: { id: r.id },
      data: {
        ...next,
        // What it says changed: it is no longer what was verified.
        status: "DRAFT",
        verifiedAt: null,
        verifiedByUserId: null,
        verificationNote: null,
        reviewDueOn: null,
        // Whoever changed it may not verify it.
        createdByUserId: ctx.userId,
      },
    });
    await log(tx, ctx, r, "updated", { changed, wasVerified: r.status === "VERIFIED" });
    // Others who rely on it hear that it is no longer verified (ADR-317).
    if (r.status === "VERIFIED") await notifyRequirementChangedInTx(tx, ctx, r, "EDITED");
  });
}

/** Someone other than its author confirms it against the source, with a date to check again. */
export async function verifyRequirement(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = verifySchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  if (parsed.data.reviewDueOn <= businessDate(ctx.timeZone))
    throw businessRuleViolation("REVIEW_DATE_PAST", "Choose a review date in the future", {
      field: "reviewDueOn",
    });
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await lockRequirement(tx, ctx, id);
    if (r.createdByUserId === ctx.userId)
      throw businessRuleViolation(
        "SELF_VERIFICATION_NOT_ALLOWED",
        "Someone other than the person who entered it must verify it",
      );
    await tx.regulatoryRequirement.update({
      where: { id: r.id },
      data: {
        status: "VERIFIED",
        verifiedAt: new Date(),
        verifiedByUserId: ctx.userId,
        verificationNote: parsed.data.note,
        reviewDueOn: asDate(parsed.data.reviewDueOn),
      },
    });
    await log(tx, ctx, r, "verified", parsed.data);
  });
}

export async function retireRequirement(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = retireSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await lockRequirement(tx, ctx, id);
    await tx.regulatoryRequirement.update({
      where: { id: r.id },
      data: { status: "RETIRED", retiredReason: parsed.data.reason },
    });
    await log(tx, ctx, r, "retired", parsed.data);
    if (r.status === "VERIFIED") await notifyRequirementChangedInTx(tx, ctx, r, "RETIRED");
  });
}

/** The internal records a requirement can be addressed by, with their names and pages. */
async function linkTargets(tx: Tx, organizationId: string, type: LinkType, ids: string[]) {
  if (ids.length === 0) return [];
  const where = { organizationId, id: { in: ids } };
  switch (type) {
    case "FS_DOCUMENT":
      return (
        await tx.fsDocument.findMany({ where, select: { id: true, code: true, title: true } })
      ).map((d) => ({
        id: d.id,
        label: `${d.code} — ${d.title}`,
        href: `food-safety/documents/${d.id}`,
      }));
    case "HACCP_PLAN":
      return (
        await tx.haccpPlan.findMany({ where, select: { id: true, code: true, name: true } })
      ).map((p) => ({
        id: p.id,
        label: `${p.code} — ${p.name}`,
        href: `food-safety/haccp/${p.id}`,
      }));
    case "CHECKLIST_TEMPLATE":
      return (await tx.checklistTemplate.findMany({ where, select: { id: true, name: true } })).map(
        (c) => ({
          id: c.id,
          label: c.name,
          href: `food-safety/checklists/${c.id}`,
        }),
      );
    case "AUDIT_TEMPLATE":
      return (
        await tx.auditTemplate.findMany({ where, select: { id: true, code: true, name: true } })
      ).map((a) => ({
        id: a.id,
        label: `${a.code} — ${a.name}`,
        href: `food-safety/audits/templates/${a.id}`,
      }));
  }
}

export async function linkRequirement(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = linkSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await lockRequirement(tx, ctx, id);
    if ((await linkTargets(tx, ctx.organizationId, v.entityType, [v.entityId])).length === 0)
      throw notFound("Record");
    await tx.requirementLink.upsert({
      where: {
        organizationId_requirementId_entityType_entityId: {
          organizationId: ctx.organizationId,
          requirementId: r.id,
          entityType: v.entityType,
          entityId: v.entityId,
        },
      },
      create: {
        organizationId: ctx.organizationId,
        requirementId: r.id,
        ...v,
        createdByUserId: ctx.userId,
      },
      update: {},
    });
    await log(tx, ctx, r, "linked", v);
  });
}

export async function unlinkRequirement(ctx: TenantContext, id: string, linkId: string) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await lockRequirement(tx, ctx, id);
    const link = await tx.requirementLink.findFirst({
      where: { organizationId: ctx.organizationId, requirementId: r.id, id: linkId },
    });
    if (!link) throw notFound("Link");
    await tx.requirementLink.delete({ where: { id: link.id } });
    await log(tx, ctx, r, "unlinked", { entityType: link.entityType, entityId: link.entityId });
  });
}

export async function listRequirements(
  ctx: TenantContext,
  filters: { jurisdiction?: string; category?: string; includeRetired?: boolean } = {},
) {
  if (!canView(ctx)) throw forbidden();
  const today = businessDate(ctx.timeZone);
  return withTenantTx(ctx.organizationId, async (tx) =>
    (
      await tx.regulatoryRequirement.findMany({
        where: {
          organizationId: ctx.organizationId,
          ...(filters.jurisdiction ? { jurisdiction: filters.jurisdiction } : {}),
          ...(filters.category ? { category: filters.category } : {}),
          ...(filters.includeRetired ? {} : { status: { not: "RETIRED" } }),
        },
        include: { _count: { select: { links: true } } },
        orderBy: [{ jurisdiction: "asc" }, { code: "asc" }],
      })
    ).map((r) => ({
      ...r,
      state: verificationState(r.status, day(r.reviewDueOn), today),
      links: r._count.links,
    })),
  );
}

export async function getRequirement(ctx: TenantContext, id: string) {
  if (!canView(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const r = await tx.regulatoryRequirement.findFirst({
      where: { organizationId: ctx.organizationId, id },
      include: { links: { orderBy: { createdAt: "asc" } } },
    });
    if (!r) throw notFound("Requirement");
    const resolved = new Map<string, { label: string; href: string }>();
    for (const type of [
      "FS_DOCUMENT",
      "HACCP_PLAN",
      "CHECKLIST_TEMPLATE",
      "AUDIT_TEMPLATE",
    ] as const)
      for (const t of await linkTargets(
        tx,
        ctx.organizationId,
        type,
        r.links.filter((l) => l.entityType === type).map((l) => l.entityId),
      ))
        resolved.set(`${type}:${t.id}`, t);
    const users = await tx.user.findMany({
      where: {
        id: { in: [r.createdByUserId, r.verifiedByUserId].filter((x): x is string => Boolean(x)) },
      },
      select: { id: true, name: true },
    });
    const name = (u: string | null) => (u ? (users.find((x) => x.id === u)?.name ?? null) : null);
    const manage = canManageRequirements(ctx) && r.status !== "RETIRED";
    return {
      requirement: r,
      state: verificationState(r.status, day(r.reviewDueOn), businessDate(ctx.timeZone)),
      links: r.links.map((l) => ({
        ...l,
        target: resolved.get(`${l.entityType}:${l.entityId}`) ?? null,
      })),
      names: { enteredBy: name(r.createdByUserId), verifiedBy: name(r.verifiedByUserId) },
      can: { edit: manage, verify: manage && r.createdByUserId !== ctx.userId, link: manage },
    };
  });
}

/** Choices for linking: the organization's documents, plans, checklists and audit templates. */
export async function linkOptions(ctx: TenantContext) {
  if (!canManageRequirements(ctx)) return [];
  return withTenantTx(ctx.organizationId, async (tx) => {
    const o = ctx.organizationId;
    const [docs, plans, lists, audits] = await Promise.all([
      tx.fsDocument.findMany({
        where: { organizationId: o, withdrawnAt: null },
        select: { id: true, code: true, title: true },
        orderBy: { code: "asc" },
      }),
      tx.haccpPlan.findMany({
        where: { organizationId: o },
        select: { id: true, code: true, name: true, version: true },
        orderBy: { code: "asc" },
      }),
      tx.checklistTemplate.findMany({
        where: { organizationId: o, archivedAt: null },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      tx.auditTemplate.findMany({
        where: { organizationId: o, archivedAt: null },
        select: { id: true, code: true, name: true },
        orderBy: { code: "asc" },
      }),
    ]);
    return [
      ...docs.map((d) => ({
        value: `FS_DOCUMENT:${d.id}`,
        type: "FS_DOCUMENT" as const,
        label: `${d.code} — ${d.title}`,
      })),
      ...plans.map((p) => ({
        value: `HACCP_PLAN:${p.id}`,
        type: "HACCP_PLAN" as const,
        label: `${p.code} v${p.version} — ${p.name}`,
      })),
      ...lists.map((c) => ({
        value: `CHECKLIST_TEMPLATE:${c.id}`,
        type: "CHECKLIST_TEMPLATE" as const,
        label: c.name,
      })),
      ...audits.map((a) => ({
        value: `AUDIT_TEMPLATE:${a.id}`,
        type: "AUDIT_TEMPLATE" as const,
        label: `${a.code} — ${a.name}`,
      })),
    ];
  });
}

/** Counts for the Control Tower: verified, due for review, drafts, and verified ones with no control. */
export async function requirementSummary(ctx: TenantContext) {
  const rows = await listRequirements(ctx);
  return {
    total: rows.length,
    verified: rows.filter((r) => r.state === "VERIFIED").length,
    reviewDue: rows.filter((r) => r.state === "REVIEW_DUE").length,
    drafts: rows.filter((r) => r.state === "DRAFT").length,
    gaps: rows.filter((r) => r.state !== "DRAFT" && r.links === 0).length,
  };
}
