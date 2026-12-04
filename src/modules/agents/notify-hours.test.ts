import { describe, expect, it } from "vitest";
import { inNotifyHours, nextNotifyTime } from "./notify-hours";

describe("agent notice hours (ADR-225)", () => {
  it("any time when not set", () => {
    expect(inNotifyHours(3, { from: null, until: null })).toBe(true);
  });

  it("within a day's hours, the end not included", () => {
    const h = { from: 8, until: 22 };
    expect(inNotifyHours(7, h)).toBe(false);
    expect(inNotifyHours(8, h)).toBe(true);
    expect(inNotifyHours(21, h)).toBe(true);
    expect(inNotifyHours(22, h)).toBe(false);
  });

  it("past midnight when from is later than until", () => {
    const h = { from: 22, until: 6 };
    expect(inNotifyHours(23, h)).toBe(true);
    expect(inNotifyHours(2, h)).toBe(true);
    expect(inNotifyHours(6, h)).toBe(false);
    expect(inNotifyHours(12, h)).toBe(false);
  });

  it("the next start, later today or tomorrow, in the organization's zone", () => {
    const h = { from: 8, until: 22 };
    // 03:00 in Riyadh (UTC+3): today 08:00 local is 05:00 UTC.
    expect(nextNotifyTime(new Date("2027-03-04T00:00:00Z"), "Asia/Riyadh", h)).toEqual(
      new Date("2027-03-04T05:00:00Z"),
    );
    // 23:00 in Riyadh: tomorrow 08:00 local.
    expect(nextNotifyTime(new Date("2027-03-04T20:00:00Z"), "Asia/Riyadh", h)).toEqual(
      new Date("2027-03-05T05:00:00Z"),
    );
    // Within the hours: now.
    const noon = new Date("2027-03-04T09:00:00Z");
    expect(nextNotifyTime(noon, "Asia/Riyadh", h)).toBe(noon);
  });
});
