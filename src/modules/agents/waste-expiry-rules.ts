import { Decimal } from "@/lib/decimal";

/**
 * The waste & expiry agent's rules (DECISIONS.md ADR-177). Pure: what is
 * likely to be left when a lot expires, which other warehouse could use it in
 * time, and whether a week's waste is above normal. Counted from records;
 * nothing guessed: no usage means no forecast, and no history means no normal.
 */

const ZERO = new Decimal(0);

/** Whole days from today to the expiry date, the expiry day counted as usable. */
export function daysToExpiry(today: string, expiresOn: string): number {
  return Math.round((Date.parse(expiresOn) - Date.parse(today)) / 86_400_000) + 1;
}

/**
 * What will likely be left of a lot at expiry: on hand minus the warehouse's
 * average daily usage until then. Null when it should all be used.
 */
export function expirySurplus(input: {
  onHand: Decimal;
  dailyUsage: Decimal;
  days: number;
}): Decimal | null {
  if (input.days <= 0 || !input.onHand.gt(0)) return null;
  const surplus = input.onHand.minus(input.dailyUsage.times(input.days));
  return surplus.gt(0) ? surplus : null;
}

export interface TransferCandidate {
  warehouseId: string;
  /** Average daily usage of the product there. */
  dailyUsage: Decimal;
  /** What it already has of the product, usable. */
  onHand: Decimal;
}

/**
 * The warehouse that could use the most of a surplus before it expires, on
 * top of what it already holds, and how much to send there. Days are
 * shortened by `transitDays` for the trip. Null when none could use any.
 */
export function transferTarget(
  surplus: Decimal,
  candidates: readonly TransferCandidate[],
  days: number,
  transitDays = 1,
): { warehouseId: string; quantity: Decimal } | null {
  const usable = days - transitDays;
  if (usable <= 0) return null;
  let best: { warehouseId: string; quantity: Decimal } | null = null;
  for (const c of candidates) {
    if (!c.dailyUsage.gt(0)) continue;
    const room = c.dailyUsage.times(usable).minus(c.onHand);
    if (!room.gt(0)) continue;
    const quantity = Decimal.min(room, surplus);
    if (!best || quantity.gt(best.quantity)) best = { warehouseId: c.warehouseId, quantity };
  }
  return best;
}

/**
 * Whether the last week's waste of a product is above normal: at least the
 * minimum value, and more than the average of the weeks before by the given
 * percent. Weeks without waste count as zero; with no earlier week, nothing is
 * normal yet, so only the minimum applies.
 */
export function wasteAboveNormal(input: {
  lastWeek: Decimal;
  earlierWeeks: readonly Decimal[];
  increasePercent: number;
  minValue: Decimal;
}): { average: Decimal } | null {
  if (!input.lastWeek.gt(0) || input.lastWeek.lt(input.minValue)) return null;
  if (input.earlierWeeks.length === 0) return null;
  const average = input.earlierWeeks
    .reduce((a, w) => a.plus(w), ZERO)
    .dividedBy(input.earlierWeeks.length);
  const threshold = average.times(new Decimal(100).plus(input.increasePercent)).dividedBy(100);
  return input.lastWeek.gt(threshold) ? { average } : null;
}
