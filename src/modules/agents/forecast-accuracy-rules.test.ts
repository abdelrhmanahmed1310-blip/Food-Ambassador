import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { accuracyExamples, forecastAccuracy } from "./forecast-accuracy-rules";

const line = (sku: string, wape: string | null, shortHistory = false) => ({
  warehouse: "MAIN",
  sku,
  wape: wape === null ? null : new Decimal(wape),
  shortHistory,
});

describe("forecast accuracy (ADR-254)", () => {
  it("sorts products by how far their forecasts were off", () => {
    const acc = forecastAccuracy(
      [
        line("RICE", "0.12"),
        line("OIL", "0.63"),
        line("SALT", "0.30"),
        line("EGGS", "0.95"),
        line("NEW", null, true),
        line("IDLE", null),
      ],
      50,
    );
    expect(acc.unreliable.map((x) => [x.sku, x.percent])).toEqual([
      ["EGGS", 95],
      ["OIL", 63],
    ]);
    expect(acc.reliable.map((x) => x.sku)).toEqual(["RICE"]);
    expect(acc.shortHistory).toBe(1);
    expect(accuracyExamples(acc.unreliable)).toBe("MAIN/EGGS (95%), MAIN/OIL (63%)");
  });

  it("reports no unreliable forecasts when switched off", () => {
    expect(forecastAccuracy([line("EGGS", "0.95")], 0).unreliable).toEqual([]);
  });
});
