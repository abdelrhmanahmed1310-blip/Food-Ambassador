import { Decimal } from "@/lib/decimal";

/**
 * Limits suggested from approval history (DECISIONS.md ADR-176). Pure. Only
 * a suggestion: a settings manager accepts it or not; nothing changes alone.
 *
 * From the agent's proposals people decided in the window: the highest value
 * they approved that is below the lowest value they rejected as the wrong
 * amount. Rejections for other reasons (not needed, already done, timing…)
 * say nothing about size and are not counted. No suggestion with fewer than
 * MIN_APPROVED approvals, or when nothing approved is below that rejection.
 */

export const LIMIT_WINDOW_DAYS = 90;
export const MIN_APPROVED = 10;

export interface SizedDecision {
  value: Decimal;
  approved: boolean;
  /** Rejected with the reason "wrong amount". */
  wrongAmount: boolean;
}

export interface LimitSuggestion {
  limit: Decimal;
  approved: number;
  highestApproved: Decimal;
  lowestWrongAmount: Decimal | null;
}

export function suggestLimit(decisions: readonly SizedDecision[]): LimitSuggestion | null {
  const approved = decisions.filter((d) => d.approved).map((d) => d.value);
  if (approved.length < MIN_APPROVED) return null;
  const wrong = decisions.filter((d) => !d.approved && d.wrongAmount).map((d) => d.value);
  const lowestWrongAmount = wrong.length ? Decimal.min(...wrong) : null;
  const below = lowestWrongAmount ? approved.filter((v) => v.lt(lowestWrongAmount)) : approved;
  if (below.length === 0) return null;
  return {
    limit: Decimal.max(...below),
    approved: approved.length,
    highestApproved: Decimal.max(...approved),
    lowestWrongAmount,
  };
}

/** A price rise as a percent of the old price, or null when not a rise. */
export function risePercent(price: string, newPrice: string): Decimal | null {
  const p = new Decimal(price);
  const n = new Decimal(newPrice);
  if (!p.gt(0) || !n.gt(p)) return null;
  return n.dividedBy(p).minus(1).times(100);
}
