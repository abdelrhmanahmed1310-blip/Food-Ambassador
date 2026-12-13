import { Decimal } from "@/lib/decimal";

/**
 * How well demand forecasts held up (DECISIONS.md ADR-254), from the
 * reorder plan's own back-test: each product's one-day-ahead forecasts over
 * the last 14 days against what was used (WAPE: absolute errors over actual
 * demand). No forecasts are stored; nothing is guessed.
 */

/** Below this error a forecast has held up well enough to order by. */
export const RELIABLE_BELOW_PERCENT = 20;

export interface ForecastLine {
  warehouse: string;
  sku: string;
  /** null: no demand in the back-test, or history too short. */
  wape: Decimal | null;
  shortHistory: boolean;
}

export interface ForecastAccuracy {
  /** Error above the agent's limit: min/max levels are safer for these. */
  unreliable: Array<{ warehouse: string; sku: string; percent: number }>;
  /** Error below RELIABLE_BELOW_PERCENT: could be ordered by forecast. */
  reliable: Array<{ warehouse: string; sku: string; percent: number }>;
  shortHistory: number;
}

export function forecastAccuracy(
  lines: readonly ForecastLine[],
  errorAbovePercent: number,
): ForecastAccuracy {
  const out: ForecastAccuracy = { unreliable: [], reliable: [], shortHistory: 0 };
  for (const l of lines) {
    if (l.shortHistory) {
      out.shortHistory += 1;
      continue;
    }
    if (!l.wape) continue;
    const percent = Number(l.wape.times(100).toDecimalPlaces(0).toFixed(0));
    const entry = { warehouse: l.warehouse, sku: l.sku, percent };
    if (errorAbovePercent > 0 && percent > errorAbovePercent) out.unreliable.push(entry);
    else if (percent < RELIABLE_BELOW_PERCENT) out.reliable.push(entry);
  }
  out.unreliable.sort((a, b) => b.percent - a.percent || a.sku.localeCompare(b.sku));
  out.reliable.sort((a, b) => a.percent - b.percent || a.sku.localeCompare(b.sku));
  return out;
}

/** "WH/SKU (63%)" examples for a finding. */
export function accuracyExamples(list: ForecastAccuracy["unreliable"], max = 5): string {
  return list
    .slice(0, max)
    .map((x) => `${x.warehouse}/${x.sku} (${x.percent}%)`)
    .join(", ");
}
