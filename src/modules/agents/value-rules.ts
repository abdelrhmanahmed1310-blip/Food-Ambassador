import { Decimal, DECIMAL_PATTERN, roundTo } from "@/lib/decimal";

/**
 * What approved agent proposals were worth, from their own records
 * (DECISIONS.md ADR-252). Only amounts the proposal itself carries are
 * added up: credits requested from suppliers, payouts claimed from delivery
 * platforms, the value of stock moved before it expired. Other kinds are
 * counted, never valued: a cheaper supplier or a new dish price saves per
 * unit or per portion, and nothing recorded says how many units will be
 * bought or sold, so any total would be invented.
 */

export const VALUE_METRICS = [
  "CREDITS_REQUESTED",
  "PAYOUTS_CLAIMED",
  "STOCK_SAVED",
  "CHEAPER_SUPPLIERS",
  "PRICES_FIXED",
  "INGREDIENTS_SWAPPED",
  "CAMPAIGNS_DRAFTED",
] as const;
export type ValueMetric = (typeof VALUE_METRICS)[number];

const MONEY_KIND: Partial<Record<string, [ValueMetric, string]>> = {
  CREDIT_REQUEST: ["CREDITS_REQUESTED", "total"],
  PAYOUT_CLAIM: ["PAYOUTS_CLAIMED", "total"],
  TRANSFER: ["STOCK_SAVED", "value"],
};
const COUNT_KIND: Partial<Record<string, ValueMetric>> = {
  SUPPLIER_SWITCH: "CHEAPER_SUPPLIERS",
  PRICE_CHANGE: "PRICES_FIXED",
  RECIPE_CHANGE: "INGREDIENTS_SWAPPED",
  WIN_BACK_CAMPAIGN: "CAMPAIGNS_DRAFTED",
};

export interface ProposalValue {
  metric: ValueMetric;
  /** A money amount and its currency, only for metrics that are valued. */
  amount?: string;
  currency?: string;
}

/** What one approved proposal counts for, or null when it counts for nothing here. */
export function proposalValue(kind: string, detail: unknown): ProposalValue | null {
  const d = (detail ?? {}) as Record<string, unknown>;
  const money = MONEY_KIND[kind];
  if (money) {
    const [metric, field] = money;
    const raw = d[field];
    const currency = typeof d.currency === "string" ? d.currency : undefined;
    if (typeof raw !== "string" || !DECIMAL_PATTERN.test(raw) || !currency) return { metric };
    return { metric, amount: raw, currency };
  }
  const counted = COUNT_KIND[kind];
  return counted ? { metric: counted } : null;
}

export interface ValueLine {
  metric: ValueMetric;
  count: number;
  /** Sums per currency, money metrics only; never added across currencies. */
  amounts: Array<{ currency: string; amount: string }>;
}

/** Add up values: a count per metric, and per currency for valued ones. */
export function tallyValues(values: ReadonlyArray<ProposalValue | null>): ValueLine[] {
  const byMetric = new Map<ValueMetric, { count: number; sums: Map<string, Decimal> }>();
  for (const v of values) {
    if (!v) continue;
    const line = byMetric.get(v.metric) ?? { count: 0, sums: new Map<string, Decimal>() };
    line.count += 1;
    if (v.amount && v.currency)
      line.sums.set(v.currency, (line.sums.get(v.currency) ?? new Decimal(0)).plus(v.amount));
    byMetric.set(v.metric, line);
  }
  return VALUE_METRICS.flatMap((metric) => {
    const line = byMetric.get(metric);
    if (!line) return [];
    return [
      {
        metric,
        count: line.count,
        amounts: [...line.sums.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([currency, amount]) => ({ currency, amount: roundTo(amount, 2).toFixed(2) })),
      },
    ];
  });
}

/**
 * The agents a monthly target can be set for (ADR-261): those whose
 * proposals carry money, with the metric the target is measured on.
 */
export const TARGET_METRIC = {
  INVOICE_MATCHING: "CREDITS_REQUESTED",
  DELIVERY_PAYOUTS: "PAYOUTS_CLAIMED",
  WASTE_EXPIRY: "STOCK_SAVED",
} as const satisfies Record<string, ValueMetric>;
export type TargetAgent = keyof typeof TARGET_METRIC;
export const TARGET_AGENTS = Object.keys(TARGET_METRIC) as TargetAgent[];

/**
 * How far a month's value is towards a target (ADR-261): only amounts in the
 * target's currency count; the percent is rounded down and may pass 100.
 */
export function targetProgress(
  target: { amount: string; currency: string },
  metric: ValueMetric,
  lines: readonly ValueLine[],
) {
  const line = lines.find((l) => l.metric === metric);
  const achieved = new Decimal(
    line?.amounts.find((a) => a.currency === target.currency)?.amount ?? "0",
  );
  const goal = new Decimal(target.amount);
  const percent = goal.gt(0) ? achieved.div(goal).times(100).floor().toNumber() : 0;
  return {
    achieved: roundTo(achieved, 2).toFixed(2),
    percent,
    met: achieved.gte(goal),
  };
}
