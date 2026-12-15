import { Decimal } from "@/lib/decimal";

/**
 * Theoretical against actual usage (DECISIONS.md ADR-269), for one product
 * at one warehouse over a period, from what the ledger records:
 *
 * - theoretical: what recipes and documents say was used — sold (recipe
 *   use of POS sales and sales imports), used in production, delivered to
 *   customers, plus POS sales the stock could not cover (open shortfalls);
 * - waste: recorded write-offs;
 * - unexplained: stock that went missing without a reason — count
 *   differences (a count below the system is a loss) and manual adjustments;
 * - actual = theoretical + waste + unexplained;
 * - variance = actual − theoretical, also as a percent of theoretical.
 *
 * Quantities are in the product's base unit, values in the warehouse's
 * currency; shortfalls have no value (no stock moved for them yet).
 */

export interface UsageInput {
  sold: Decimal;
  production: Decimal;
  delivered: Decimal;
  /** Open POS shortfalls: sold, not yet taken from stock. */
  shortfall: Decimal;
  waste: Decimal;
  /** Count differences, positive for a loss. */
  countLoss: Decimal;
  /** Manual adjustments, positive for stock taken out. */
  adjusted: Decimal;
}

export interface UsageFigures {
  theoretical: Decimal;
  waste: Decimal;
  unexplained: Decimal;
  actual: Decimal;
  variance: Decimal;
  /** Variance as a percent of theoretical; null without theoretical use. */
  variancePercent: Decimal | null;
}

export function usageFigures(i: UsageInput): UsageFigures {
  const theoretical = i.sold.plus(i.production).plus(i.delivered).plus(i.shortfall);
  const unexplained = i.countLoss.plus(i.adjusted);
  const variance = i.waste.plus(unexplained);
  const actual = theoretical.plus(variance);
  return {
    theoretical,
    waste: i.waste,
    unexplained,
    actual,
    variance,
    variancePercent: theoretical.gt(0) ? variance.div(theoretical).times(100) : null,
  };
}

/** A variance this far above theoretical use (percent) is flagged. */
export const VARIANCE_FLAG_PERCENT = 5;

export type UsageFlag = "HIGH_VARIANCE" | "NOT_COUNTED" | "GAIN";

/**
 * Why a row needs a look: a variance above the flag percent; used in the
 * period but never counted in it (an unexplained loss only shows at a
 * count, so the variance may be understated); or more stock found than
 * expected (often a missed receipt or a recipe that uses too much).
 */
export function usageFlags(f: UsageFigures, counted: boolean): UsageFlag[] {
  const flags: UsageFlag[] = [];
  if (f.variancePercent && f.variancePercent.gt(VARIANCE_FLAG_PERCENT)) flags.push("HIGH_VARIANCE");
  if (f.theoretical.gt(0) && !counted) flags.push("NOT_COUNTED");
  if (f.unexplained.lt(0)) flags.push("GAIN");
  return flags;
}
