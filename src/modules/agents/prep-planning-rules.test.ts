import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { prepLine, type PlanRow } from "./prep-planning-rules";

/** Rules of the prep planning agent (ADR-287). */

const row = (over: Partial<PlanRow> = {}): PlanRow => ({
  recipe: { id: "r1", code: "SAUCE" },
  product: { sku: "SAUCE-K", unit: "kg" },
  demand: new Decimal(0),
  batches: new Decimal(0),
  yieldQuantity: new Decimal(2),
  yieldUnit: "kg",
  forecast: { status: "SHORT_HISTORY" },
  ...over,
});

describe("prep planning rules (ADR-287)", () => {
  it("plans what requests or the stock level need, in whole batches", () => {
    expect(prepLine(row(), true)).toBeNull();
    expect(prepLine(row({ demand: new Decimal(5), batches: new Decimal(3) }), true)).toEqual({
      recipeId: "r1",
      recipe: "SAUCE",
      sku: "SAUCE-K",
      batches: "3",
      quantity: "6",
      unit: "kg",
      reason: "REQUESTS",
    });
    expect(prepLine(row({ batches: new Decimal(1) }), false)?.reason).toBe("REORDER");
  });

  it("plans the forecast's batches when they are more, only with the forecast on", () => {
    const r = row({
      batches: new Decimal(1),
      forecast: { status: "OK", batches: new Decimal(4) },
    });
    expect(prepLine(r, true)).toMatchObject({ batches: "4", quantity: "8", reason: "FORECAST" });
    expect(prepLine(r, false)).toMatchObject({ batches: "1", reason: "REORDER" });
  });
});
