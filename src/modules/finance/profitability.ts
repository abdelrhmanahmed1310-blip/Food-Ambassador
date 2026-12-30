import "server-only";
import { Decimal } from "@/lib/decimal";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden, notFound, validationFailed } from "@/server/errors";
import { branchPnl } from "./pnl";
import {
  applyScenario,
  BASE_MONTHS,
  baseFrom,
  DEFAULT_VARIABLE_GROUPS,
  investmentReturns,
  investmentSchema,
  lastFullMonths,
  outlook,
  promotionComparison,
  scenarioSchema,
} from "./profitability-rules";

/**
 * Profitability tools (DECISIONS.md ADR-321): break-even and what-if
 * scenarios on a branch's actual P&L, investment cases, and promotion
 * effectiveness. Actual figures come from the records; everything else is a
 * forecast from the changes a person entered, and is shown as one.
 */

export const canSeeProfitability = (ctx: TenantContext) => holdsAnyGrant(ctx.grants, "pnl.view");
const canPlan = (ctx: TenantContext) => hasPermission(ctx.grants, "budgets.manage");

/** The planner for one branch: its actual base, break-even, and saved scenarios. */
export async function profitPlanner(ctx: TenantContext, branchId?: string) {
  if (!canSeeProfitability(ctx)) throw forbidden();
  const period = lastFullMonths(businessDate(ctx.timeZone));
  const all = await branchPnl(ctx, period);
  const branch = all.branches.find((b) => b.id === branchId) ?? all.branches[0] ?? null;
  if (!branch)
    return { period, branches: [], branch: null, scenarios: [], can: { plan: canPlan(ctx) } };
  const pnl = await branchPnl(ctx, period, { branchId: branch.id });
  const total = pnl.columns.find((c) => c.kind === "TOTAL")!;
  const totals = total.values as Partial<Record<string, Decimal>>;
  const base = baseFrom(totals, BASE_MONTHS, DEFAULT_VARIABLE_GROUPS);
  const scenarios = await withTenantTx(ctx.organizationId, (tx) =>
    tx.profitScenario.findMany({
      where: { organizationId: ctx.organizationId, branchId: branch.id, archivedAt: null },
      orderBy: { createdAt: "asc" },
    }),
  );
  return {
    period,
    branches: all.branches,
    branch,
    currency: total.currency,
    hasSales: !base.sales.isZero(),
    actual: outlook(base),
    scenarios: scenarios.map((s) => {
      // Each scenario keeps its own view of which costs move with sales.
      const own = baseFrom(totals, BASE_MONTHS, s.variableGroups);
      const before = outlook(own);
      const after = outlook(
        applyScenario(own, {
          priceChangePct: new Decimal(s.priceChangePct.toString()),
          volumeChangePct: new Decimal(s.volumeChangePct.toString()),
          foodCostChangePct: new Decimal(s.foodCostChangePct.toString()),
          fixedCostChange: new Decimal(s.fixedCostChange.toString()),
        }),
      );
      return {
        id: s.id,
        name: s.name,
        note: s.note,
        changes: {
          price: s.priceChangePct.toString(),
          volume: s.volumeChangePct.toString(),
          foodCost: s.foodCostChangePct.toString(),
          fixed: s.fixedCostChange.toString(),
        },
        variableGroups: s.variableGroups,
        before,
        after,
        profitChange: after.profit.minus(before.profit),
      };
    }),
    can: { plan: canPlan(ctx) },
  };
}

export async function createScenario(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "budgets.manage");
  const parsed = scenarioSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const bid = uuidSchema.safeParse(v.branchId);
    const branch = bid.success
      ? await tx.branch.findFirst({
          where: { organizationId: ctx.organizationId, id: bid.data },
          select: { id: true },
        })
      : null;
    if (!branch || !hasPermission(ctx.grants, "pnl.view", { branchId: branch.id }))
      throw notFound("Branch");
    const s = await tx.profitScenario.create({
      data: {
        organizationId: ctx.organizationId,
        branchId: branch.id,
        name: v.name,
        variableGroups: v.variableGroups,
        priceChangePct: v.priceChangePct,
        volumeChangePct: v.volumeChangePct,
        foodCostChangePct: v.foodCostChangePct,
        fixedCostChange: v.fixedCostChange,
        note: v.note ?? null,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "profit_scenario.created",
      entityType: "profit_scenario",
      entityId: s.id,
      changes: {
        name: v.name,
        price: v.priceChangePct,
        volume: v.volumeChangePct,
        foodCost: v.foodCostChangePct,
        fixed: v.fixedCostChange,
      },
    });
    return { id: s.id };
  });
}

export async function archiveScenario(ctx: TenantContext, id: string) {
  assertPermission(ctx.grants, "budgets.manage");
  const sid = uuidSchema.safeParse(id);
  if (!sid.success) throw notFound("Scenario");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await tx.profitScenario.findFirst({
      where: { organizationId: ctx.organizationId, id: sid.data, archivedAt: null },
    });
    if (!s) throw notFound("Scenario");
    await tx.profitScenario.update({ where: { id: s.id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, actorOf(ctx), {
      action: "profit_scenario.archived",
      entityType: "profit_scenario",
      entityId: s.id,
      changes: {},
    });
  });
}

// ─── Investment cases ───

export async function listInvestments(ctx: TenantContext) {
  if (!canSeeProfitability(ctx)) throw forbidden();
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.investmentCase.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      include: { scenario: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    currency: r.currency,
    investment: r.investment.toString(),
    monthlyBenefit: r.monthlyBenefit.toString(),
    months: r.months,
    discountRatePct: r.discountRatePct?.toString() ?? null,
    scenario: r.scenario?.name ?? null,
    note: r.note,
    returns: investmentReturns({
      investment: new Decimal(r.investment.toString()),
      monthlyBenefit: new Decimal(r.monthlyBenefit.toString()),
      months: r.months,
      discountRatePct:
        r.discountRatePct === null ? null : new Decimal(r.discountRatePct.toString()),
    }),
  }));
}

export async function createInvestment(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "budgets.manage");
  const parsed = investmentSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    if (v.scenarioId) {
      const sid = uuidSchema.safeParse(v.scenarioId);
      const s = sid.success
        ? await tx.profitScenario.findFirst({
            where: { organizationId: ctx.organizationId, id: sid.data },
            select: { id: true },
          })
        : null;
      if (!s) throw notFound("Scenario");
    }
    const c = await tx.investmentCase.create({
      data: {
        organizationId: ctx.organizationId,
        name: v.name,
        currency: v.currency,
        investment: v.investment,
        monthlyBenefit: v.monthlyBenefit,
        months: v.months,
        discountRatePct: v.discountRatePct,
        scenarioId: v.scenarioId,
        note: v.note ?? null,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "investment_case.created",
      entityType: "investment_case",
      entityId: c.id,
      changes: {
        name: v.name,
        investment: v.investment,
        monthlyBenefit: v.monthlyBenefit,
        months: v.months,
      },
    });
    return { id: c.id };
  });
}

export async function archiveInvestment(ctx: TenantContext, id: string) {
  assertPermission(ctx.grants, "budgets.manage");
  const cid = uuidSchema.safeParse(id);
  if (!cid.success) throw notFound("Investment");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const c = await tx.investmentCase.findFirst({
      where: { organizationId: ctx.organizationId, id: cid.data, archivedAt: null },
    });
    if (!c) throw notFound("Investment");
    await tx.investmentCase.update({ where: { id: c.id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, actorOf(ctx), {
      action: "investment_case.archived",
      entityType: "investment_case",
      entityId: c.id,
      changes: {},
    });
  });
}

// ─── Promotion effectiveness ───

export const canSeePromotionResults = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "pnl.view") || holdsAnyGrant(ctx.grants, "sales.view");

/** Longest promotion period compared, in days. */
export const PROMO_MAX_DAYS = 90;

/**
 * For each promotion that has started: its items' paid sales while it ran,
 * against the same number of days just before it. A comparison, not proof
 * that the promotion caused the change.
 */
export async function promotionEffectiveness(ctx: TenantContext) {
  if (!canSeePromotionResults(ctx)) return [];
  const today = businessDate(ctx.timeZone);
  const org = ctx.organizationId;
  return withTenantTx(org, async (tx) => {
    const promos = await tx.posPromotion.findMany({
      where: { organizationId: org, validFrom: { lte: new Date(`${today}T00:00:00Z`) } },
      orderBy: { validFrom: "desc" },
      take: 20,
    });
    const out = [];
    for (const p of promos) {
      const from = p.validFrom.toISOString().slice(0, 10);
      const endRaw = p.validTo ? p.validTo.toISOString().slice(0, 10) : today;
      let to = endRaw < today ? endRaw : today;
      if (addDays(from, PROMO_MAX_DAYS - 1) < to) to = addDays(from, PROMO_MAX_DAYS - 1);
      const days =
        Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) +
        1;
      const beforeTo = addDays(from, -1);
      const beforeFrom = addDays(from, -days);
      const inCategories = p.categoryIds.length
        ? await tx.menuItem.findMany({
            where: { organizationId: org, categoryId: { in: p.categoryIds } },
            select: { id: true },
          })
        : [];
      const items = [...new Set([...p.itemIds, ...inCategories.map((i) => i.id)])];
      const figures = async (a: string, b: string) => {
        const where = {
          organizationId: org,
          menuItemId: { in: items },
          order: {
            status: "PAID" as const,
            businessDate: { gte: new Date(`${a}T00:00:00Z`), lte: new Date(`${b}T00:00:00Z`) },
          },
        };
        const [sum, missingCost] = await Promise.all([
          tx.posOrderLine.aggregate({
            where,
            _sum: {
              quantity: true,
              refundedQuantity: true,
              netAmount: true,
              discountAmount: true,
              costAmount: true,
            },
          }),
          tx.posOrderLine.count({ where: { ...where, costAmount: null } }),
        ]);
        const d = (x: { toString(): string } | null) => new Decimal(x?.toString() ?? "0");
        return {
          days,
          units: d(sum._sum.quantity).minus(d(sum._sum.refundedQuantity)),
          net: d(sum._sum.netAmount),
          discount: d(sum._sum.discountAmount),
          // A margin needs every line's cost; otherwise it is not shown.
          cost: missingCost ? null : d(sum._sum.costAmount),
        };
      };
      if (items.length === 0) continue;
      const [during, before] = await Promise.all([
        figures(from, to),
        figures(beforeFrom, beforeTo),
      ]);
      out.push({
        id: p.id,
        name: p.name,
        percent: p.percent.toString(),
        period: { from, to, days },
        beforePeriod: { from: beforeFrom, to: beforeTo },
        items: items.length,
        ...promotionComparison(during, before),
      });
    }
    return out;
  });
}
