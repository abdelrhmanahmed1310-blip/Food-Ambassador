import { Decimal } from "@/lib/decimal";
import { holdsAnyGrant } from "@/modules/access/authorize";
import { forbidden } from "@/server/errors";
import { attentionItems } from "@/modules/analytics/attention";
import { canSeeReports, foodCostReport } from "@/modules/analytics/service";
import { canSeeStockHealth, expiringStockValue } from "@/modules/analytics/stock";
import { canSeeUsage, usageReport } from "@/modules/analytics/usage";
import { agentsOverview } from "@/modules/agents/overview";
import { canSeeAgents } from "@/modules/agents/service";
import { agentValue } from "@/modules/agents/value-report";
import { branchCompliance } from "@/modules/foodsafety/compliance";
import { listNonConformances } from "@/modules/foodsafety/nonconformances";
import { listAudits, listComplaints } from "@/modules/foodsafety/quality";
import { checklistsOnTime } from "@/modules/foodsafety/schedules";
import { listScars } from "@/modules/foodsafety/scar";
import { labOutOfSpec } from "@/modules/foodsafety/lab";
import { requirementSummary } from "@/modules/foodsafety/requirements";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { canViewTraining, trainingCompliance } from "@/modules/learning/service";
import type { TenantContext } from "@/modules/tenancy/context";
import {
  byConcern,
  countBand,
  meanScore,
  ratioPercent,
  scoreBand,
  share,
  type Tile,
} from "./rules";

/** Days the period figures look back over. */
export const TOWER_DAYS = 30;
/** Days ahead that count as near expiry. */
export const EXPIRY_DAYS = 7;
/** Full days back for checklists done on time. */
export const CHECKLIST_DAYS = 7;
/** Days back for audit results. */
export const AUDIT_DAYS = 90;

/**
 * For people who look after food safety, training, stock value or cost. Agent
 * figures join for those who also see agents, but do not open the page alone.
 */
export const canSeeControlTower = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "foodsafety.view") ||
  canViewTraining(ctx) ||
  canSeeStockHealth(ctx) ||
  canSeeReports(ctx).foodCost;

/**
 * The AI Control Tower (DECISIONS.md ADR-300): one page of food safety,
 * quality, people, stock, cost and agent figures, read from the services that
 * own them, with the same access the person has there. It stores nothing.
 * A tile the person may not see is left out, not shown empty.
 */
export async function controlTower(ctx: TenantContext) {
  if (!canSeeControlTower(ctx)) throw forbidden();
  const today = businessDate(ctx.timeZone);
  const from = addDays(today, -(TOWER_DAYS - 1));
  const period = { from, to: today };
  const tiles: Tile[] = [];

  if (holdsAnyGrant(ctx.grants, "foodsafety.view")) {
    const [compliance, ncs, audits, complaints, checklists] = await Promise.all([
      branchCompliance(ctx, { days: TOWER_DAYS }),
      listNonConformances(ctx, { open: true }),
      listAudits(ctx),
      listComplaints(ctx, { open: true }),
      checklistsOnTime(ctx, CHECKLIST_DAYS),
    ]);
    // Scheduled checklists done by their due time (ADR-303); no schedule, no data.
    const onTime = share(checklists.onTime, checklists.due);
    tiles.push({
      key: "CHECKLISTS_ON_TIME",
      unit: "PERCENT",
      value: onTime === null ? null : String(onTime),
      provenance: "CALCULATED",
      band: scoreBand(onTime),
      link: "food-safety/checklists",
      days: CHECKLIST_DAYS,
    });
    const score = meanScore(compliance.branches.map((b) => b.overall));
    tiles.push({
      key: "FOOD_SAFETY_SCORE",
      unit: "PERCENT",
      value: score === null ? null : String(score),
      provenance: "CALCULATED",
      band: scoreBand(score),
      link: "food-safety/compliance",
      days: TOWER_DAYS,
    });
    let passed = 0;
    let counted = 0;
    for (const b of compliance.branches)
      for (const c of b.components)
        if (c.key === "RECORDS_IN_SPEC") {
          passed += c.passed;
          counted += c.counted;
        }
    const inSpec = share(passed, counted);
    tiles.push({
      key: "RECORDS_IN_SPEC",
      unit: "PERCENT",
      value: inSpec === null ? null : String(inSpec),
      provenance: "CALCULATED",
      band: scoreBand(inSpec),
      link: "food-safety/records",
      days: TOWER_DAYS,
    });
    const critical = ncs.filter((n) => n.severity === "CRITICAL").length;
    const overdue = ncs.filter((n) => n.overdue > 0).length;
    // Past the time to respond or resolve for its priority (ADR-301).
    const pastTarget = ncs.filter((n) => n.response.responseLate || n.response.resolveLate).length;
    tiles.push(
      {
        key: "CRITICAL_NCS",
        unit: "COUNT",
        value: String(critical),
        provenance: "ACTUAL",
        band: countBand(critical, true),
        link: "food-safety/non-conformances",
      },
      {
        key: "OPEN_NCS",
        unit: "COUNT",
        value: String(ncs.length),
        provenance: "ACTUAL",
        band: countBand(ncs.length),
        link: "food-safety/non-conformances",
      },
      {
        key: "PAST_TARGET",
        unit: "COUNT",
        value: String(pastTarget),
        provenance: "ACTUAL",
        band: countBand(pastTarget, true),
        link: "food-safety/non-conformances",
      },
      {
        key: "OVERDUE_CAPA",
        unit: "COUNT",
        value: String(overdue),
        provenance: "ACTUAL",
        band: countBand(overdue, true),
        link: "food-safety/non-conformances",
      },
    );
    const since = new Date(`${addDays(today, -(AUDIT_DAYS - 1))}T00:00:00Z`);
    const recent = audits.filter(
      (a) => a.status === "COMPLETED" && a.completedAt !== null && a.completedAt >= since,
    );
    const criticalFindings = recent.reduce(
      (n, a) => n + (a.counts.find((c) => c.severity === "CRITICAL")?.count ?? 0),
      0,
    );
    const auditsOverdue = audits.filter((a) => a.overdue).length;
    const lab = await labOutOfSpec(ctx, AUDIT_DAYS);
    const reqs = await requirementSummary(ctx);
    const scarsOverdue = (await listScars(ctx, { open: true })).filter((s) => s.overdue).length;
    // Template audits completed in the period (ADR-307): their average score.
    const scored = recent.filter((a) => a.score !== null);
    const avg = scored.length
      ? scored
          .reduce((n, a) => n.plus(a.score!.toString()), new Decimal(0))
          .div(scored.length)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : null;
    tiles.push({
      key: "AUDIT_SCORE",
      unit: "PERCENT",
      value: avg === null ? null : String(avg),
      provenance: "CALCULATED",
      band: scored.some((a) => a.knockedOut) ? "POOR" : scoreBand(avg),
      link: "food-safety/audits",
      days: AUDIT_DAYS,
    });
    tiles.push(
      {
        key: "AUDITS_OVERDUE",
        unit: "COUNT",
        value: String(auditsOverdue),
        provenance: "ACTUAL",
        band: countBand(auditsOverdue),
        link: "food-safety/audits",
      },
      {
        key: "AUDIT_CRITICAL_FINDINGS",
        unit: "COUNT",
        // No audit completed in the period: no result to show, not a clean one.
        value: recent.length ? String(criticalFindings) : null,
        provenance: "ACTUAL",
        band: recent.length ? countBand(criticalFindings, true) : "NONE",
        link: "food-safety/audits",
        days: AUDIT_DAYS,
      },
      {
        // Requirements not verified or past their review date (ADR-310); none entered, no data.
        key: "REQUIREMENTS_TO_VERIFY",
        unit: "COUNT",
        value: reqs.total ? String(reqs.drafts + reqs.reviewDue) : null,
        provenance: "ACTUAL",
        band: reqs.total ? countBand(reqs.drafts + reqs.reviewDue) : "NONE",
        link: "food-safety/requirements",
      },
      {
        // Lab samples with a result out of specification (ADR-309); none resulted, no data.
        key: "LAB_OUT_OF_SPEC",
        unit: "COUNT",
        value: lab.resulted ? String(lab.failed) : null,
        provenance: "ACTUAL",
        band: lab.resulted ? countBand(lab.failed, true) : "NONE",
        link: "food-safety/lab-samples",
        days: AUDIT_DAYS,
      },
      {
        // Supplier corrective action requests past their date (ADR-308).
        key: "SCARS_OVERDUE",
        unit: "COUNT",
        value: String(scarsOverdue),
        provenance: "ACTUAL",
        band: countBand(scarsOverdue),
        link: "suppliers/corrective-requests",
      },
      {
        key: "OPEN_COMPLAINTS",
        unit: "COUNT",
        value: String(complaints.length),
        provenance: "ACTUAL",
        band: countBand(complaints.length),
        link: "food-safety/complaints",
      },
    );
  }

  if (canViewTraining(ctx)) {
    const t = await trainingCompliance(ctx);
    const pct = share(t.compliant + t.expiring, t.required);
    tiles.push({
      key: "TRAINING_COMPLIANCE",
      unit: "PERCENT",
      value: pct === null ? null : String(pct),
      provenance: "CALCULATED",
      band: scoreBand(pct),
      link: "hr/learning",
    });
  }

  if (canSeeStockHealth(ctx)) {
    const e = await expiringStockValue(ctx, EXPIRY_DAYS);
    tiles.push({
      key: "EXPIRING_STOCK",
      unit: "MONEY",
      value: e.lots === 0 ? "0" : e.value.toFixed(2),
      currency: e.currency,
      provenance: "CALCULATED",
      band: e.lots === 0 ? "GOOD" : "FAIR",
      link: "reports/stock",
      days: EXPIRY_DAYS,
    });
  }

  if (canSeeReports(ctx).foodCost) {
    const c = await foodCostReport(ctx, period);
    tiles.push(
      {
        key: "FOOD_COST",
        unit: "PERCENT",
        value: ratioPercent(c.total.foodCost),
        provenance: "CALCULATED",
        band: "NONE",
        link: "reports/food-cost",
        days: TOWER_DAYS,
      },
      {
        key: "WASTE_SHARE",
        unit: "PERCENT",
        value: ratioPercent(
          c.total.net === null || c.total.net.isZero() ? null : c.total.waste.div(c.total.net),
        ),
        provenance: "CALCULATED",
        band: "NONE",
        link: "reports/waste",
        days: TOWER_DAYS,
      },
    );
  }

  if (canSeeUsage(ctx)) {
    const u = await usageReport(ctx, period);
    const v = u.total.variancePercent;
    tiles.push({
      key: "USAGE_VARIANCE",
      unit: "PERCENT",
      value: v === null ? null : v.toDecimalPlaces(1).toFixed(1),
      provenance: "CALCULATED",
      band: "NONE",
      link: "reports/usage",
      days: TOWER_DAYS,
    });
  }

  let value: Awaited<ReturnType<typeof agentValue>>["months"][number] | null = null;
  if (canSeeAgents(ctx)) {
    const [o, v] = await Promise.all([agentsOverview(ctx), agentValue(ctx, 1)]);
    tiles.push({
      key: "AGENT_PROPOSALS_WAITING",
      unit: "COUNT",
      value: String(o.waiting),
      provenance: "ACTUAL",
      band: countBand(o.waiting),
      link: "agents/inbox",
    });
    value = v.months.at(-1) ?? null;
  }

  return {
    today,
    tiles: byConcern(tiles),
    /** What the agents' approved proposals were worth this month (ADR-252), calculated. */
    agentValue: value,
    /** The open items across modules, most urgent first (the needs-attention list). */
    attention: (await attentionItems(ctx)).slice(0, 8),
  };
}
