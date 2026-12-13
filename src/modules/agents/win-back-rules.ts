import { Decimal } from "@/lib/decimal";
import { matches, type CustomerStats, type SegmentRules } from "@/modules/crm/rules";

/**
 * The win-back agent's rules (DECISIONS.md ADR-182). Pure: which guests are
 * lapsed regulars, as segment conditions (ADR-118), so the segment made on
 * approval holds exactly the guests counted.
 */

export const REGULAR_WINDOW_DAYS = 365;

export function lapsedRules(s: {
  lapsedDays: number;
  lostDays: number;
  minOrders: number;
}): SegmentRules {
  return {
    windowDays: REGULAR_WINDOW_DAYS,
    minOrders: s.minOrders,
    notVisitedForDays: s.lapsedDays,
    visitedWithinDays: s.lostDays,
  };
}

/** Lapsed regulars, how many agreed to receive offers, and what they spent in the window. */
export function lapsedRegulars(
  stats: readonly CustomerStats[],
  rules: SegmentRules,
  today: string,
): { count: number; reachable: number; spend: Decimal } {
  const lapsed = stats.filter((s) => matches(s, rules, today));
  return {
    count: lapsed.length,
    reachable: lapsed.filter((s) => s.marketingConsent).length,
    spend: lapsed.reduce((a, s) => a.plus(s.spend), new Decimal(0)),
  };
}
