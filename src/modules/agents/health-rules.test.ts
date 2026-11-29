import { describe, expect, it } from "vitest";
import { healthIssues, lastSlot } from "./health-rules";

/** Agent health (ADR-183). */

// 2026-11-30 is a Monday.
const base = {
  enabled: true,
  noAccess: false,
  recent: ["SUCCEEDED"],
  lastRunDay: "2026-11-30",
  runDays: [1, 2, 3, 4, 5, 6, 7],
  runHour: 6,
  local: { date: "2026-11-30", hour: 10 },
  enabledSince: "2026-11-01",
};

describe("lastSlot", () => {
  it("is today after the run hour, else the latest earlier weekday", () => {
    expect(lastSlot([1, 2, 3, 4, 5, 6, 7], 6, { date: "2026-11-30", hour: 10 })).toBe("2026-11-30");
    expect(lastSlot([1, 2, 3, 4, 5, 6, 7], 6, { date: "2026-11-30", hour: 5 })).toBe("2026-11-29");
    expect(lastSlot([3], 6, { date: "2026-11-30", hour: 10 })).toBe("2026-11-25");
    // Within today's grace, yesterday's slot is the one to check.
    expect(lastSlot([1, 2, 3, 4, 5, 6, 7], 0, { date: "2026-11-30", hour: 1 }, 2)).toBe(
      "2026-11-29",
    );
  });
});

describe("healthIssues", () => {
  it("is quiet for a healthy or switched-off agent", () => {
    expect(healthIssues(base)).toEqual([]);
    expect(healthIssues({ ...base, enabled: false, recent: ["FAILED", "FAILED"] })).toEqual([]);
  });
  it("flags two failed runs in a row and lost access", () => {
    expect(healthIssues({ ...base, recent: ["FAILED", "FAILED", "SUCCEEDED"] })).toEqual([
      "FAILING",
    ]);
    expect(healthIssues({ ...base, recent: ["FAILED", "SUCCEEDED"] })).toEqual([]);
    expect(healthIssues({ ...base, noAccess: true })).toEqual(["NO_ACCESS"]);
  });
  it("still flags a missed slot from yesterday while inside today's grace", () => {
    expect(
      healthIssues({
        ...base,
        runHour: 0,
        lastRunDay: "2026-11-28",
        local: { date: "2026-11-30", hour: 1 },
      }),
    ).toEqual(["NOT_RUNNING"]);
  });
  it("flags not running after the slot and the grace hours, not before or for a new agent", () => {
    expect(healthIssues({ ...base, lastRunDay: "2026-11-29" })).toEqual(["NOT_RUNNING"]);
    expect(
      healthIssues({ ...base, lastRunDay: "2026-11-29", local: { date: "2026-11-30", hour: 7 } }),
    ).toEqual([]);
    expect(
      healthIssues({
        ...base,
        lastRunDay: null,
        enabledSince: "2026-11-30",
        local: { date: "2026-11-30", hour: 7 },
      }),
    ).toEqual([]);
    expect(healthIssues({ ...base, lastRunDay: null, enabledSince: "2026-11-29" })).toEqual([
      "NOT_RUNNING",
    ]);
  });
});
