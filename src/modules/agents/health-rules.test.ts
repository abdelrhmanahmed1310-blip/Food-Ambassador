import { describe, expect, it } from "vitest";
import { healthIssues, lastSlot, lastSlotAt } from "./health-rules";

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

describe("several runs a day (ADR-191)", () => {
  const every = [1, 2, 3, 4, 5, 6, 7];
  it("finds the latest hour past its grace, over all hours", () => {
    expect(lastSlotAt(every, [6, 11, 15], { date: "2026-11-30", hour: 14 }, 2)).toEqual({
      date: "2026-11-30",
      hour: 11,
    });
    expect(lastSlotAt(every, [6, 11, 15], { date: "2026-11-30", hour: 7 }, 2)).toEqual({
      date: "2026-11-29",
      hour: 15,
    });
  });
  it("reports a missed extra hour even when the day's first run happened", () => {
    const base = {
      enabled: true,
      noAccess: false,
      recent: ["SUCCEEDED"],
      runDays: every,
      runHour: 6,
      extraRunHours: [11, 15],
      local: { date: "2026-11-30", hour: 14 },
      enabledSince: "2026-11-01",
    };
    // Ran at 06:00 only: the 11:00 run is missing.
    expect(healthIssues({ ...base, lastRunDay: "2026-11-30", lastRunHour: 6 })).toEqual([
      "NOT_RUNNING",
    ]);
    expect(healthIssues({ ...base, lastRunDay: "2026-11-30", lastRunHour: 11 })).toEqual([]);
    // 15:00 is still within its grace at 16:00.
    expect(
      healthIssues({
        ...base,
        local: { date: "2026-11-30", hour: 16 },
        lastRunDay: "2026-11-30",
        lastRunHour: 11,
      }),
    ).toEqual([]);
  });
});
