import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
import type { LabelContent } from "@/modules/nutrition/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, conflict, notFound, validationFailed } from "@/server/errors";
import { appliesFor, checkLabel, labelRuleSchema } from "./label-rule-rules";
import { verificationState } from "./requirement-rules";

/**
 * Label checks (DECISIONS.md ADR-311). A check belongs to a labelling
 * requirement (ADR-310) and tests one property of a generated label
 * (ADR-040). Only checks of verified requirements apply; those of drafts are
 * listed as not applied. A reviewer may still approve a label that fails a
 * check, but must say why, and the failed checks go in the audit log.
 */

export async function addLabelRule(ctx: TenantContext, requirementId: string, rawInput: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = labelRuleSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const r = await tx.regulatoryRequirement.findFirst({
      where: { organizationId: ctx.organizationId, id: requirementId },
      select: { id: true, code: true, status: true, category: true },
    });
    if (!r) throw notFound("Requirement");
    if (r.status === "RETIRED")
      throw businessRuleViolation("REQUIREMENT_RETIRED", "The requirement is retired");
    if (r.category !== "LABELLING" && r.category !== "ALLERGENS")
      throw businessRuleViolation(
        "NOT_A_LABELLING_REQUIREMENT",
        "Label checks belong to labelling or allergen requirements",
      );
    const live = await tx.labelRule.count({
      where: {
        organizationId: ctx.organizationId,
        requirementId: r.id,
        kind: v.kind,
        nutrient: v.nutrient ?? null,
        archivedAt: null,
      },
    });
    if (live) throw conflict("This check exists", { field: "kind", reason: "checkExists" });
    const rule = await tx.labelRule.create({
      data: {
        organizationId: ctx.organizationId,
        requirementId: r.id,
        kind: v.kind,
        nutrient: v.nutrient ?? null,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "requirement.label_check_added",
      entityType: "regulatory_requirement",
      entityId: r.id,
      changes: { code: r.code, ...v },
    });
    return rule;
  });
}

export async function removeLabelRule(ctx: TenantContext, ruleId: string) {
  assertPermission(ctx.grants, "foodsafety.manage");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const rule = await tx.labelRule.findFirst({
      where: { organizationId: ctx.organizationId, id: ruleId, archivedAt: null },
      include: { requirement: { select: { code: true } } },
    });
    if (!rule) throw notFound("Check");
    await tx.labelRule.update({ where: { id: rule.id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, actorOf(ctx), {
      action: "requirement.label_check_removed",
      entityType: "regulatory_requirement",
      entityId: rule.requirementId,
      changes: { code: rule.requirement.code, kind: rule.kind, nutrient: rule.nutrient },
    });
  });
}

export async function listLabelRules(ctx: TenantContext, requirementId: string) {
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.labelRule.findMany({
      where: { organizationId: ctx.organizationId, requirementId, archivedAt: null },
      select: { id: true, kind: true, nutrient: true },
      orderBy: { createdAt: "asc" },
    }),
  );
}

export interface LabelCheck {
  ruleId: string;
  kind: string;
  nutrient: string | null;
  requirement: { id: string; code: string; title: string; jurisdiction: string; state: string };
  /** NOT_APPLIED: the requirement is not verified, so the check does not count. */
  outcome: "PASS" | "FAIL" | "NOT_APPLIED";
  missing?: string[];
}

/** Every live check against a label's content. */
export async function labelCheckResultsInTx(
  tx: Tx,
  ctx: TenantContext,
  content: LabelContent,
): Promise<LabelCheck[]> {
  const today = businessDate(ctx.timeZone);
  const rules = await tx.labelRule.findMany({
    where: {
      organizationId: ctx.organizationId,
      archivedAt: null,
      requirement: { status: { not: "RETIRED" } },
    },
    include: {
      requirement: {
        select: {
          id: true,
          code: true,
          title: true,
          jurisdiction: true,
          status: true,
          reviewDueOn: true,
        },
      },
    },
    orderBy: [{ requirement: { code: "asc" } }, { createdAt: "asc" }],
  });
  return rules.map((rule) => {
    const r = rule.requirement;
    const state = verificationState(
      r.status,
      r.reviewDueOn?.toISOString().slice(0, 10) ?? null,
      today,
    );
    const base = {
      ruleId: rule.id,
      kind: rule.kind,
      nutrient: rule.nutrient,
      requirement: { id: r.id, code: r.code, title: r.title, jurisdiction: r.jurisdiction, state },
    };
    if (!appliesFor(state)) return { ...base, outcome: "NOT_APPLIED" as const };
    return { ...base, ...checkLabel(content, rule) };
  });
}
