import { z } from "zod";
import { Decimal, DECIMAL_PATTERN } from "@/lib/decimal";
import { optionalText, requiredText } from "@/modules/shared/schemas";
import { EXPENSE_GROUPS, type ExpenseGroup } from "./expense-rules";

/**
 * Profitability tools (DECISIONS.md ADR-321). Pure. The base is a branch's
 * actual P&L; everything computed from changes to it is a forecast and is
 * labelled as one. No benchmark, margin target or rate is built in.
 */

/** Full months the base averages over. */
export const BASE_MONTHS = 3;

/** Groups that move with sales unless the person says otherwise: delivery commissions. */
export const DEFAULT_VARIABLE_GROUPS: readonly ExpenseGroup[] = ["DELIVERY"];

/** The last `n` full calendar months before `today` (ISO dates). */
export function lastFullMonths(today: string, n = BASE_MONTHS) {
  const [y, m] = today.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1, 0));
  const start = new Date(Date.UTC(y, m - 1 - n, 1));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export interface Base {
  months: number;
  sales: Decimal;
  costOfSales: Decimal;
  otherVariable: Decimal;
  fixed: Decimal;
}

/** Monthly averages from P&L totals over `months`, split by what moves with sales. */
export function baseFrom(
  totals: Partial<Record<string, Decimal>>,
  months: number,
  variableGroups: readonly string[],
): Base {
  const v = (k: string) => totals[k] ?? new Decimal(0);
  const per = (d: Decimal) => d.div(months);
  let otherVariable = v("STOCK_LOSSES");
  let fixed = new Decimal(0);
  for (const g of EXPENSE_GROUPS)
    if (variableGroups.includes(g)) otherVariable = otherVariable.plus(v(g));
    else fixed = fixed.plus(v(g));
  return {
    months,
    sales: per(v("SALES")),
    costOfSales: per(v("COST_OF_SALES")),
    otherVariable: per(otherVariable),
    fixed: per(fixed),
  };
}

const money = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const pct = (d: Decimal) => d.times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);

/** Profit, contribution, break-even sales and margin of safety for one month's figures. */
export function outlook(b: Pick<Base, "sales" | "costOfSales" | "otherVariable" | "fixed">) {
  const variable = b.costOfSales.plus(b.otherVariable);
  const contribution = b.sales.minus(variable);
  const profit = contribution.minus(b.fixed);
  const ratio = b.sales.isZero() ? null : contribution.div(b.sales);
  // No break-even when each sale loses money or nothing was sold.
  const breakEven = ratio === null || ratio.lte(0) ? null : b.fixed.div(ratio);
  return {
    sales: money(b.sales),
    variable: money(variable),
    contribution: money(contribution),
    fixed: money(b.fixed),
    profit: money(profit),
    contributionPct: ratio === null ? null : pct(ratio),
    breakEvenSales: breakEven === null ? null : money(breakEven),
    marginOfSafetyPct:
      breakEven === null || b.sales.isZero() ? null : pct(b.sales.minus(breakEven).div(b.sales)),
  };
}

export interface Adjustments {
  priceChangePct: Decimal;
  volumeChangePct: Decimal;
  foodCostChangePct: Decimal;
  fixedCostChange: Decimal;
}

/**
 * The base with the changes applied. Sales move with price and volume; cost
 * of sales with volume and the food cost per unit; other variable costs as
 * a share of sales; fixed costs by the amount given.
 */
export function applyScenario(b: Base, a: Adjustments) {
  const price = a.priceChangePct.div(100).plus(1);
  const volume = a.volumeChangePct.div(100).plus(1);
  const unitCost = a.foodCostChangePct.div(100).plus(1);
  const sales = b.sales.times(price).times(volume);
  return {
    sales,
    costOfSales: b.costOfSales.times(volume).times(unitCost),
    otherVariable: b.sales.isZero() ? b.otherVariable : b.otherVariable.times(sales.div(b.sales)),
    fixed: b.fixed.plus(a.fixedCostChange),
  };
}

const signedPct = (max: number, min: number) =>
  z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : "0"))
    .refine((v) => DECIMAL_PATTERN.test(v), { error: "invalidNumber" })
    .refine((v) => new Decimal(v).gte(min) && new Decimal(v).lte(max), { error: "outOfRange" });

export const scenarioSchema = z.object({
  branchId: z.string().trim().min(1, { error: "required" }),
  name: requiredText(120),
  priceChangePct: signedPct(500, -90),
  volumeChangePct: signedPct(1000, -100),
  foodCostChangePct: signedPct(500, -90),
  fixedCostChange: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : "0"))
    .refine((v) => DECIMAL_PATTERN.test(v), { error: "invalidNumber" }),
  variableGroups: z.array(z.enum(EXPENSE_GROUPS)).default([]),
  note: optionalText(500),
});

// ─── Investment cases ───

export const investmentSchema = z.object({
  name: requiredText(120),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, { error: "invalidCurrency" }),
  investment: z
    .string()
    .trim()
    .refine((v) => DECIMAL_PATTERN.test(v) && new Decimal(v).gt(0), { error: "positiveNumber" }),
  monthlyBenefit: z
    .string()
    .trim()
    .refine((v) => DECIMAL_PATTERN.test(v), { error: "invalidNumber" }),
  months: z.coerce.number().int().min(1).max(240),
  discountRatePct: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : null))
    .refine(
      (v) =>
        v === null || (DECIMAL_PATTERN.test(v) && new Decimal(v).gte(0) && new Decimal(v).lte(100)),
      {
        error: "outOfRange",
      },
    ),
  scenarioId: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null),
  note: optionalText(500),
});

/**
 * Payback in months, return over the horizon, and present value at the
 * yearly rate given (monthly compounding). Payback is null when the benefit
 * is not positive or is not reached within the horizon.
 */
export function investmentReturns(c: {
  investment: Decimal;
  monthlyBenefit: Decimal;
  months: number;
  discountRatePct: Decimal | null;
}) {
  const total = c.monthlyBenefit.times(c.months);
  const paybackMonths = c.monthlyBenefit.lte(0) ? null : c.investment.div(c.monthlyBenefit);
  let npv: Decimal | null = null;
  if (c.discountRatePct !== null) {
    const monthly = new Decimal(1)
      .plus(c.discountRatePct.div(100))
      .pow(new Decimal(1).div(12))
      .minus(1);
    let pv = new Decimal(0);
    for (let m = 1; m <= c.months; m++) pv = pv.plus(c.monthlyBenefit.div(monthly.plus(1).pow(m)));
    npv = money(pv.minus(c.investment));
  }
  return {
    totalBenefit: money(total),
    net: money(total.minus(c.investment)),
    roiPct: pct(total.minus(c.investment).div(c.investment)),
    paybackMonths:
      paybackMonths === null || paybackMonths.gt(c.months)
        ? null
        : paybackMonths.toDecimalPlaces(1, Decimal.ROUND_UP),
    npv,
  };
}

// ─── Promotion effectiveness ───

export interface PromoFigures {
  days: number;
  units: Decimal;
  net: Decimal;
  discount: Decimal;
  cost: Decimal | null;
}

/** Per-day figures for a period, and the change from the period before. */
export function promotionComparison(during: PromoFigures, before: PromoFigures) {
  const daily = (f: PromoFigures) => ({
    units: f.units.div(f.days),
    net: f.net.div(f.days),
    discount: f.discount.div(f.days),
    margin: f.cost === null ? null : f.net.minus(f.cost).div(f.days),
  });
  const d = daily(during);
  const b = daily(before);
  const change = (x: Decimal | null, y: Decimal | null) =>
    x === null || y === null || y.isZero() ? null : pct(x.minus(y).div(y.abs()));
  return {
    during: {
      units: d.units.toDecimalPlaces(2),
      net: money(d.net),
      discount: money(d.discount),
      margin: d.margin === null ? null : money(d.margin),
    },
    before: {
      units: b.units.toDecimalPlaces(2),
      net: money(b.net),
      discount: money(b.discount),
      margin: b.margin === null ? null : money(b.margin),
    },
    unitsChangePct: change(d.units, b.units),
    netChangePct: change(d.net, b.net),
    marginChangePct: change(d.margin, b.margin),
  };
}
