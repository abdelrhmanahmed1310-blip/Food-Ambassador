import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { cheaperSource, riseOverAverage } from "./supplier-price-rules";

/** The supplier prices agent's rules (ADR-181). */

const d = (v: string) => new Decimal(v);
const src = (supplierId: string, unitPrice: string, preferred = false, currency = "SAR") => ({
  supplierId,
  unitPrice: d(unitPrice),
  currency,
  preferred,
});

describe("riseOverAverage", () => {
  it("is the percent above the average, or nothing", () => {
    expect(riseOverAverage(d("11.5"), d("10"))?.toString()).toBe("15");
    expect(riseOverAverage(d("10"), d("10"))).toBeNull();
    expect(riseOverAverage(d("10"), d("0"))).toBeNull();
  });
});

describe("cheaperSource", () => {
  it("picks the cheapest other source in the same currency, from the minimum saving", () => {
    const r = cheaperSource(
      [src("A", "10", true), src("B", "9"), src("C", "8.5"), src("D", "1", false, "USD")],
      5,
    );
    expect([r?.from.supplierId, r?.to.supplierId, r?.savingPercent.toString()]).toEqual([
      "A",
      "C",
      "15",
    ]);
  });
  it("proposes nothing below the minimum, or without a preferred source", () => {
    expect(cheaperSource([src("A", "10", true), src("B", "9.8")], 5)).toBeNull();
    expect(cheaperSource([src("A", "10"), src("B", "5")], 5)).toBeNull();
  });
});
