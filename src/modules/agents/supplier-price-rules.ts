import { Decimal } from "@/lib/decimal";

/**
 * The supplier prices agent's rules (DECISIONS.md ADR-181). Pure: a price
 * rise against the recent average, and a cheaper supplier for the same
 * product. Prices are compared per base unit and in one currency only;
 * anything else is not compared.
 */

/** Percent by which the latest price is above the average, one decimal; null when not above. */
export function riseOverAverage(latest: Decimal, average: Decimal): Decimal | null {
  if (!average.gt(0) || !latest.gt(average)) return null;
  return latest.dividedBy(average).minus(1).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
}

export interface PricedSource {
  supplierId: string;
  /** Per product base unit. */
  unitPrice: Decimal;
  currency: string;
  preferred: boolean;
}

/**
 * The cheapest other source in the preferred source's currency that is
 * cheaper by at least `minSavingPercent`, with the saving in percent.
 */
export function cheaperSource(
  sources: readonly PricedSource[],
  minSavingPercent: number,
): { from: PricedSource; to: PricedSource; savingPercent: Decimal } | null {
  const from = sources.find((s) => s.preferred);
  if (!from || !from.unitPrice.gt(0)) return null;
  const others = sources
    .filter((s) => !s.preferred && s.currency === from.currency && s.unitPrice.gt(0))
    .sort((a, b) => a.unitPrice.comparedTo(b.unitPrice));
  const to = others[0];
  if (!to) return null;
  const saving = new Decimal(1).minus(to.unitPrice.dividedBy(from.unitPrice)).times(100);
  if (saving.lt(minSavingPercent) || !saving.gt(0)) return null;
  return { from, to, savingPercent: saving.toDecimalPlaces(1, Decimal.ROUND_HALF_UP) };
}
