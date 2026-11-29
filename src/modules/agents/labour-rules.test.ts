import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { labourShare, localSlot, minutesBySlot, staffingBands } from "./labour-rules";

/** The labour vs sales agent's rules (ADR-178). */

const RUH = "Asia/Riyadh"; // UTC+3, no daylight saving
const at = (iso: string) => new Date(iso);

describe("slots", () => {
  it("reads the local weekday and hour", () => {
    // 2026-11-30 is a Monday; 09:30 UTC is 12:30 in Riyadh.
    expect(localSlot(at("2026-11-30T09:30:00Z"), RUH)).toEqual({ weekday: 1, hour: 12 });
    expect(localSlot(at("2026-11-29T21:30:00Z"), RUH)).toEqual({ weekday: 1, hour: 0 });
  });
  it("splits worked sessions into local hours, skipping sessions without both punches", () => {
    const m = minutesBySlot(
      [
        { in: at("2026-11-30T09:30:00Z"), out: at("2026-11-30T11:00:00Z") }, // 12:30–14:00
        { in: at("2026-11-30T10:00:00Z"), out: null },
      ],
      RUH,
    );
    expect(Object.fromEntries(m)).toEqual({ "1:12": 30, "1:13": 60 });
  });
});

describe("staffing bands", () => {
  it("groups consecutive hours outside the range and suggests a headcount", () => {
    const minutes = new Map([
      ["1:12", 4 * 60 * 2], // 4 people for 2 weeks
      ["1:13", 4 * 60 * 2],
      ["1:14", 2 * 60 * 2],
      ["1:19", 1 * 60 * 2],
    ]);
    const sales = new Map([
      ["1:12", new Decimal(400)], // 200 a week: 50 per staff-hour — over-staffed
      ["1:13", new Decimal(480)], // 240 a week: 60 — over-staffed
      ["1:14", new Decimal(800)], // 400 a week: 200 — in range
      ["1:19", new Decimal(1200)], // 600 a week: 600 — under-staffed
    ]);
    const bands = staffingBands({
      minutes,
      sales,
      weeks: 2,
      minPerHour: new Decimal(100),
      maxPerHour: new Decimal(300),
    });
    expect(bands).toEqual([
      {
        weekday: 1,
        from: 12,
        to: 14,
        direction: "OVER",
        avgStaff: "4.0",
        avgSales: "220.00",
        suggestedStaff: "1.1",
      },
      {
        weekday: 1,
        from: 19,
        to: 20,
        direction: "UNDER",
        avgStaff: "1.0",
        avgSales: "600.00",
        suggestedStaff: "3.0",
      },
    ]);
  });
});

describe("labour share", () => {
  it("is cost over sales in percent, none without sales", () => {
    expect(labourShare(new Decimal(3000), new Decimal(10000))?.toString()).toBe("30");
    expect(labourShare(new Decimal(1), new Decimal(0))).toBeNull();
  });
});
