import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  daysToExpiry,
  expirySurplus,
  transferTarget,
  wasteAboveNormal,
} from "./waste-expiry-rules";

/** The waste & expiry agent's rules (ADR-177). */

const d = (v: string | number) => new Decimal(v);

describe("expiry surplus", () => {
  it("counts the expiry day as usable", () => {
    expect(daysToExpiry("2026-12-01", "2026-12-01")).toBe(1);
    expect(daysToExpiry("2026-12-01", "2026-12-07")).toBe(7);
  });
  it("is on hand minus usage until expiry, or nothing when it will be used", () => {
    expect(expirySurplus({ onHand: d(20), dailyUsage: d(2), days: 5 })?.toString()).toBe("10");
    expect(expirySurplus({ onHand: d(10), dailyUsage: d(2), days: 5 })).toBeNull();
    expect(expirySurplus({ onHand: d(8), dailyUsage: d(0), days: 3 })?.toString()).toBe("8");
    expect(expirySurplus({ onHand: d(8), dailyUsage: d(1), days: 0 })).toBeNull();
  });
});

describe("transfer target", () => {
  it("picks the warehouse that can use the most in time, after the trip", () => {
    const r = transferTarget(
      d(10),
      [
        { warehouseId: "A", dailyUsage: d(1), onHand: d(0) },
        { warehouseId: "B", dailyUsage: d(3), onHand: d(4) },
        { warehouseId: "C", dailyUsage: d(0), onHand: d(0) },
      ],
      4,
    );
    // A: 1 × 3 = 3; B: 3 × 3 − 4 = 5.
    expect([r?.warehouseId, r?.quantity.toString()]).toEqual(["B", "5"]);
  });
  it("never sends more than the surplus, and nothing when there is no time", () => {
    expect(
      transferTarget(
        d(2),
        [{ warehouseId: "A", dailyUsage: d(5), onHand: d(0) }],
        5,
      )?.quantity.toString(),
    ).toBe("2");
    expect(
      transferTarget(d(2), [{ warehouseId: "A", dailyUsage: d(5), onHand: d(0) }], 1),
    ).toBeNull();
  });
});

describe("waste above normal", () => {
  const base = { increasePercent: 100, minValue: d(50) };
  it("flags a week more than the percent above the average of earlier weeks", () => {
    expect(
      wasteAboveNormal({
        ...base,
        lastWeek: d(300),
        earlierWeeks: [d(100), d(100), d(100), d(0)],
      })?.average.toString(),
    ).toBe("75");
    expect(
      wasteAboveNormal({ ...base, lastWeek: d(150), earlierWeeks: [d(100), d(50)] }),
    ).toBeNull();
  });
  it("ignores small amounts and products without history", () => {
    expect(wasteAboveNormal({ ...base, lastWeek: d(40), earlierWeeks: [d(0)] })).toBeNull();
    expect(wasteAboveNormal({ ...base, lastWeek: d(400), earlierWeeks: [] })).toBeNull();
    expect(
      wasteAboveNormal({
        ...base,
        lastWeek: d(60),
        earlierWeeks: [d(0), d(0)],
      })?.average.toString(),
    ).toBe("0");
  });
});
