import "server-only";
import { Decimal } from "@/lib/decimal";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import { canSeeAgents } from "@/modules/agents/service";
import { agentValue } from "@/modules/agents/value-report";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { branchPnl, canSeePnl } from "@/modules/finance/pnl";
import { sumFigures, type PnlFigures } from "@/modules/finance/pnl-rules";
import { businessDate } from "@/modules/inventory/rules";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import {
  activeMonths,
  add,
  changePct,
  endSchema,
  initiativeSchema,
  listSums,
  periodOf,
  returnOnFees,
  startSchema,
  validationSchema,
  type Period,
  type Sums,
} from "./rules";

/**
 * Value Realization Center (DECISIONS.md ADR-322): what the business expected,
 * what someone checked, and how its records moved, for a month or a year,
 * against what it paid for the platform. The three are never added together.
 */

export const canSeeValue = (ctx: TenantContext) => hasPermission(ctx.grants, "org.settings.manage");

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const dec = (v: { toString(): string } | null | undefined) =>
  v === null || v === undefined ? null : new Decimal(v.toString());

/** The organization's P&L totals for a period, in its base currency (branches in other currencies are left out). */
async function pnlTotals(ctx: TenantContext, from: string, to: string) {
  const r = await branchPnl(ctx, { from, to });
  const own = r.columns.filter((c) => c.kind === "BRANCH" && c.currency === ctx.baseCurrency);
  const figures = sumFigures(own.map((c) => c.values as unknown as PnlFigures));
  const v = (k: string) => (figures as Record<string, Decimal | undefined>)[k] ?? new Decimal(0);
  const sales = v("SALES");
  const cost = v("COST_OF_SALES");
  const expenses = [
    "OCCUPANCY",
    "UTILITIES",
    "STAFF",
    "MARKETING",
    "REPAIRS",
    "ADMINISTRATION",
    "DELIVERY",
    "OTHER",
  ].reduce((n, k) => n.plus(v(k)), new Decimal(0));
  const losses = v("STOCK_LOSSES");
  return {
    sales,
    foodCostPct: sales.isZero() ? null : cost.div(sales).times(100),
    grossMarginPct: sales.isZero() ? null : sales.minus(cost).div(sales).times(100),
    stockLosses: losses,
    operatingResult: sales.minus(cost).minus(losses).minus(expenses),
    hasSales: !sales.isZero(),
    otherCurrencies: r.columns.some((c) => c.kind === "BRANCH" && c.currency !== ctx.baseCurrency),
  };
}

/** Agents' recorded amounts (requested or claimed, not received) for the period's months. */
async function agentAmounts(ctx: TenantContext, period: Period, today: string) {
  if (!canSeeAgents(ctx)) return { sums: new Map() as Sums, counted: 0, available: false };
  const [ty, tm] = today.slice(0, 7).split("-").map(Number);
  const [fy, fm] = period.months[0].split("-").map(Number);
  const back = (ty - fy) * 12 + (tm - fm) + 1;
  // The agents' value report reaches back 24 months.
  if (back < 1 || back > 24) return { sums: new Map() as Sums, counted: 0, available: back < 1 };
  const v = await agentValue(ctx, back);
  const sums: Sums = new Map();
  let counted = 0;
  for (const m of v.months.filter((x) => period.months.includes(x.month)))
    for (const line of m.total) {
      counted += line.count;
      for (const a of line.amounts) add(sums, a.currency, new Decimal(a.amount));
    }
  return { sums, counted, available: true };
}

export async function valueReport(ctx: TenantContext, rawPeriod?: string) {
  if (!canSeeValue(ctx)) throw forbidden();
  const today = businessDate(ctx.timeZone);
  const period = periodOf(rawPeriod, today);
  const org = ctx.organizationId;
  const fromDate = new Date(`${period.from}T00:00:00Z`);
  const toEnd = new Date(Date.parse(`${period.to}T00:00:00Z`) + 86_400_000);
  const prevFrom = new Date(`${period.previous.from}T00:00:00Z`);
  const data = await withTenantTx(org, async (tx) => {
    const [
      initiatives,
      statements,
      actionsDone,
      actionsDonePrev,
      ncsClosed,
      ncsClosedPrev,
      hiNow,
      hiPrev,
    ] = await Promise.all([
      tx.valueInitiative.findMany({
        where: { organizationId: org },
        orderBy: { createdAt: "asc" },
      }),
      tx.billingStatement.findMany({
        where: { organizationId: org, month: { in: period.months }, status: "ISSUED" },
        select: { month: true, currency: true, total: true },
      }),
      tx.complianceAction.count({
        where: { organizationId: org, status: "DONE", closedAt: { gte: fromDate, lt: toEnd } },
      }),
      tx.complianceAction.count({
        where: { organizationId: org, status: "DONE", closedAt: { gte: prevFrom, lt: fromDate } },
      }),
      tx.nonConformance.count({
        where: { organizationId: org, closedAt: { gte: fromDate, lt: toEnd } },
      }),
      tx.nonConformance.count({
        where: { organizationId: org, closedAt: { gte: prevFrom, lt: fromDate } },
      }),
      tx.healthIndexSnapshot.findFirst({
        where: { organizationId: org, day: { lt: toEnd } },
        orderBy: { day: "desc" },
        select: { day: true, overall: true },
      }),
      tx.healthIndexSnapshot.findFirst({
        where: { organizationId: org, day: { lt: fromDate } },
        orderBy: { day: "desc" },
        select: { day: true, overall: true },
      }),
    ]);
    const users = await tx.user.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              initiatives
                .flatMap((i) => [i.createdByUserId, i.validatedByUserId])
                .filter((x): x is string => Boolean(x)),
            ),
          ],
        },
      },
      select: { id: true, name: true },
    });
    return {
      initiatives,
      statements,
      actionsDone,
      actionsDonePrev,
      ncsClosed,
      ncsClosedPrev,
      hiNow,
      hiPrev,
      users,
    };
  });
  const name = (id: string | null) =>
    id ? (data.users.find((u) => u.id === id)?.name ?? null) : null;

  // ── Estimated and validated, from initiatives ──
  const estimated: Sums = new Map();
  const validated: Sums = new Map();
  let estimatedHours = new Decimal(0);
  let validatedHours = new Decimal(0);
  const initiatives = data.initiatives.map((i) => {
    const months = activeMonths(
      { status: i.status, startedOn: day(i.startedOn), endedOn: day(i.endedOn) },
      period.months,
    );
    // Only initiatives running in the period count; others add nothing, not a zero.
    const est = months ? (dec(i.estimatedMonthly)?.times(months) ?? null) : null;
    const val = months && i.validatedAt ? (dec(i.validatedMonthly)?.times(months) ?? null) : null;
    if (est) add(estimated, i.currency, est);
    if (val) add(validated, i.currency, val);
    if (i.estimatedHours)
      estimatedHours = estimatedHours.plus(dec(i.estimatedHours)!.times(months));
    if (i.validatedAt && i.validatedHours)
      validatedHours = validatedHours.plus(dec(i.validatedHours)!.times(months));
    return {
      id: i.id,
      title: i.title,
      category: i.category,
      status: i.status,
      currency: i.currency,
      startedOn: day(i.startedOn),
      endedOn: day(i.endedOn),
      estimatedMonthly: i.estimatedMonthly?.toString() ?? null,
      estimatedHours: i.estimatedHours?.toString() ?? null,
      validatedMonthly: i.validatedMonthly?.toString() ?? null,
      validatedHours: i.validatedHours?.toString() ?? null,
      evidence: i.evidence,
      validated: Boolean(i.validatedAt),
      validatedBy: name(i.validatedByUserId),
      createdBy: name(i.createdByUserId),
      monthsInPeriod: months,
      canValidate: !i.validatedAt && i.createdByUserId !== ctx.userId && i.status !== "PLANNED",
    };
  });

  // ── Agents' recorded amounts: estimated, not received ──
  const agents = await agentAmounts(ctx, period, today);

  // ── Subscription fees actually billed ──
  const fees: Sums = new Map();
  for (const s of data.statements) add(fees, s.currency, new Decimal(s.total.toString()));

  // ── Actual movement in the records ──
  let actual = null;
  if (canSeePnl(ctx)) {
    const [now, before] = await Promise.all([
      pnlTotals(ctx, period.from, period.to),
      pnlTotals(ctx, period.previous.from, period.previous.to),
    ]);
    const r = (d: Decimal | null) =>
      d === null ? null : d.toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
    const m = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    actual = {
      currency: ctx.baseCurrency,
      hasSales: now.hasSales || before.hasSales,
      otherCurrencies: now.otherCurrencies,
      rows: [
        {
          key: "sales",
          now: m(now.sales),
          before: m(before.sales),
          change: changePct(now.sales, before.sales),
          money: true,
        },
        {
          key: "foodCostPct",
          now: r(now.foodCostPct),
          before: r(before.foodCostPct),
          change: null,
          money: false,
        },
        {
          key: "grossMarginPct",
          now: r(now.grossMarginPct),
          before: r(before.grossMarginPct),
          change: null,
          money: false,
        },
        {
          key: "stockLosses",
          now: m(now.stockLosses),
          before: m(before.stockLosses),
          change: changePct(now.stockLosses, before.stockLosses),
          money: true,
        },
        {
          key: "operatingResult",
          now: m(now.operatingResult),
          before: m(before.operatingResult),
          change: changePct(now.operatingResult, before.operatingResult),
          money: true,
        },
      ],
    };
  }

  return {
    period,
    today,
    estimated: {
      initiatives: listSums(estimated),
      hours: estimatedHours.toDecimalPlaces(1),
      agents: listSums(agents.sums),
      agentProposals: agents.counted,
      agentsAvailable: agents.available,
    },
    validated: { initiatives: listSums(validated), hours: validatedHours.toDecimalPlaces(1) },
    actual,
    compliance: {
      actionsDone: data.actionsDone,
      actionsDonePrev: data.actionsDonePrev,
      ncsClosed: data.ncsClosed,
      ncsClosedPrev: data.ncsClosedPrev,
      healthNow: data.hiNow?.overall?.toNumber() ?? null,
      healthBefore: data.hiPrev?.overall?.toNumber() ?? null,
    },
    fees: listSums(fees),
    roi: { validated: returnOnFees(validated, fees), estimated: returnOnFees(estimated, fees) },
    initiatives,
  };
}

async function log(
  ctx: TenantContext,
  tx: Parameters<Parameters<typeof withTenantTx>[1]>[0],
  id: string,
  action: string,
  changes: Record<string, unknown>,
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `value_initiative.${action}`,
    entityType: "value_initiative",
    entityId: id,
    changes,
  });
}

export async function createInitiative(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = initiativeSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const i = await tx.valueInitiative.create({
      data: {
        organizationId: ctx.organizationId,
        title: v.title,
        category: v.category,
        currency: v.currency,
        estimatedMonthly: v.estimatedMonthly,
        estimatedHours: v.estimatedHours,
        status: v.status,
        startedOn: v.startedOn ? new Date(`${v.startedOn}T00:00:00Z`) : null,
        note: v.note ?? null,
        createdByUserId: ctx.userId,
      },
    });
    await log(ctx, tx, i.id, "created", {
      category: v.category,
      estimatedMonthly: v.estimatedMonthly,
      estimatedHours: v.estimatedHours,
    });
    return { id: i.id };
  });
}

async function loadInitiative(
  tx: Parameters<Parameters<typeof withTenantTx>[1]>[0],
  ctx: TenantContext,
  id: string,
) {
  const parsed = uuidSchema.safeParse(id);
  const i = parsed.success
    ? await tx.valueInitiative.findFirst({
        where: { organizationId: ctx.organizationId, id: parsed.data },
      })
    : null;
  if (!i) throw notFound("Initiative");
  return i;
}

export async function startInitiative(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = startSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const i = await loadInitiative(tx, ctx, id);
    if (i.status !== "PLANNED")
      throw businessRuleViolation("INITIATIVE_NOT_PLANNED", "Only a planned initiative starts");
    await tx.valueInitiative.update({
      where: { id: i.id },
      data: { status: "ACTIVE", startedOn: new Date(`${parsed.data.startedOn}T00:00:00Z`) },
    });
    await log(ctx, tx, i.id, "started", { startedOn: parsed.data.startedOn });
  });
}

export async function endInitiative(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = endSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const i = await loadInitiative(tx, ctx, id);
    if (i.status !== "ACTIVE")
      throw businessRuleViolation("INITIATIVE_NOT_ACTIVE", "Only a running initiative ends");
    if (parsed.data.endedOn < day(i.startedOn)!)
      throw businessRuleViolation("END_BEFORE_START", "It cannot end before it started", {
        field: "endedOn",
      });
    await tx.valueInitiative.update({
      where: { id: i.id },
      data: { status: "ENDED", endedOn: new Date(`${parsed.data.endedOn}T00:00:00Z`) },
    });
    await log(ctx, tx, i.id, "ended", { endedOn: parsed.data.endedOn });
  });
}

/** Someone other than its author confirms the benefit against the evidence. */
export async function validateInitiative(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = validationSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const i = await loadInitiative(tx, ctx, id);
    if (i.validatedAt) throw businessRuleViolation("INITIATIVE_VALIDATED", "Already validated");
    if (i.status === "PLANNED")
      throw businessRuleViolation(
        "INITIATIVE_NOT_STARTED",
        "A planned initiative has nothing to validate yet",
      );
    if (i.createdByUserId === ctx.userId)
      throw businessRuleViolation(
        "INITIATIVE_SELF_VALIDATION",
        "Someone other than who entered it must validate it",
      );
    await tx.valueInitiative.update({
      where: { id: i.id },
      data: {
        validatedMonthly: parsed.data.validatedMonthly,
        validatedHours: parsed.data.validatedHours,
        evidence: parsed.data.evidence,
        validatedByUserId: ctx.userId,
        validatedAt: new Date(),
      },
    });
    await log(ctx, tx, i.id, "validated", {
      validatedMonthly: parsed.data.validatedMonthly,
      validatedHours: parsed.data.validatedHours,
    });
  });
}
