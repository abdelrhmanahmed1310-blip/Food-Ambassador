import { describe, expect, it } from "vitest";
import {
  dayStatus,
  daysMask,
  daysOf,
  isScheduledOn,
  isoWeekday,
  localDateTime,
  scheduleSchema,
} from "./schedule-rules";

describe("checklists by shift (ADR-303)", () => {
  it("keeps weekdays as bits", () => {
    expect(daysMask([1, 2, 3, 4, 5])).toBe(31);
    expect(daysOf(31)).toEqual([1, 2, 3, 4, 5]);
    expect(daysOf(daysMask([7, 7, 6]))).toEqual([6, 7]);
    // 2026-12-21 is a Monday, 2026-12-27 a Sunday.
    expect(isoWeekday("2026-12-21")).toBe(1);
    expect(isoWeekday("2026-12-27")).toBe(7);
    expect(isScheduledOn(31, "2026-12-27")).toBe(false);
    expect(isScheduledOn(64, "2026-12-27")).toBe(true);
  });

  it("reads the local date and time at the branch", () => {
    const t = new Date("2026-12-23T22:30:00Z");
    expect(localDateTime(t, "Asia/Riyadh")).toEqual({ date: "2026-12-24", time: "01:30" });
    expect(localDateTime(t, "UTC")).toEqual({ date: "2026-12-23", time: "22:30" });
  });

  it("is due, overdue, missed, or done on time or late", () => {
    const now = { date: "2026-12-23", time: "10:00" };
    expect(dayStatus("09:00", "2026-12-23", now, ["08:45", "09:30"])).toBe("DONE");
    expect(dayStatus("09:00", "2026-12-23", now, ["09:30"])).toBe("DONE_LATE");
    expect(dayStatus("11:00", "2026-12-23", now, [])).toBe("DUE");
    expect(dayStatus("09:00", "2026-12-23", now, [])).toBe("OVERDUE");
    expect(dayStatus("09:00", "2026-12-22", now, [])).toBe("MISSED");
  });

  it("checks a schedule", () => {
    const ok = {
      templateId: "01890000-0000-7000-8000-000000000001",
      branchId: "01890000-0000-7000-8000-000000000002",
      shift: "OPENING",
      dueTime: "09:30",
      days: ["1", "2", "3"],
      roleKey: "",
    };
    expect(scheduleSchema.parse(ok)).toMatchObject({ days: 7, roleKey: undefined });
    expect(scheduleSchema.safeParse({ ...ok, dueTime: "25:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...ok, days: [] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...ok, shift: "NIGHT" }).success).toBe(false);
  });
});
