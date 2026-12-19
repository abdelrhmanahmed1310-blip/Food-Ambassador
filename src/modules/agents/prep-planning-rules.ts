import { Decimal } from "@/lib/decimal";

/**
 * Rules of the prep planning agent (DECISIONS.md ADR-287). Pure: the runner
 * reads the production plan of a kitchen (ADR-121); these rules pick, per
 * preparation, how many batches to propose and why.
 */

export type PrepReason = "REQUESTS" | "REORDER" | "FORECAST";

export interface PlanRow {
  recipe: { id: string; code: string };
  product: { sku: string; unit: string };
  /** Open branch requests for the output, in its base unit. */
  demand: Decimal;
  /** Batches for requests and the reorder maximum, after stock and planned batches. */
  batches: Decimal;
  /** Quantity of one batch, in the recipe's yield unit. */
  yieldQuantity: Decimal;
  yieldUnit: string;
  forecast: { status: "OK"; batches: Decimal } | { status: "SHORT_HISTORY" };
}

export interface PrepLine {
  recipeId: string;
  recipe: string;
  sku: string;
  batches: string;
  quantity: string;
  unit: string;
  reason: PrepReason;
}

/**
 * The batches to make: what requests and the reorder maximum need, or, with
 * the forecast on and a forecast that has the history, the forecast's batches
 * when they are more. Nothing when neither needs a batch.
 */
export function prepLine(row: PlanRow, useForecast: boolean): PrepLine | null {
  const byForecast =
    useForecast && row.forecast.status === "OK" ? row.forecast.batches : new Decimal(0);
  const batches = Decimal.max(row.batches, byForecast);
  if (!batches.gt(0)) return null;
  const reason: PrepReason = byForecast.gt(row.batches)
    ? "FORECAST"
    : row.demand.gt(0)
      ? "REQUESTS"
      : "REORDER";
  return {
    recipeId: row.recipe.id,
    recipe: row.recipe.code,
    sku: row.product.sku,
    batches: batches.toFixed(0),
    quantity: batches.times(row.yieldQuantity).toFixed(),
    unit: row.yieldUnit,
    reason,
  };
}
