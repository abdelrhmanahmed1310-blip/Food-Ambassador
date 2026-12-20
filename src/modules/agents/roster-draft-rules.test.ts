import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { neededHours, planDay, shiftHours } from "./roster-draft-rules";

/** Rules of the draft roster (ADR-296). */

const shift = (employee: string, startTime: string, endTime: string, breakMinutes = 0) => ({
  employeeId: employee,
  employee,
  startTime,
  endTime,
  breakMinutes,
  templateId: null,
});

describe("draft roster rules (ADR-296)", () => {
  it("counts paid hours, past midnight too, and the hours sales need", () => {
    expect(shiftHours(shift("a", "09:00", "17:00", 60))).toBe(7);
    expect(shiftHours(shift("a", "18:00", "02:00"))).toBe(8);
    // 1,300 of sales at 200 an hour: 6.5 h, to the half hour.
    expect(neededHours(new Decimal(1300), new Decimal(200))).toBe(6.5);
    expect(neededHours(new Decimal(1250), new Decimal(200))).toBe(6.5);
  });

  it("drops the latest-starting shifts while the rest still cover the need", () => {
    const day = [
      shift("a", "08:00", "16:00"),
      shift("b", "12:00", "20:00"),
      shift("c", "16:00", "23:00"),
    ];
    const p = planDay(day, 14);
    expect(p.kept.map((s) => s.employee)).toEqual(["a", "b"]);
    expect(p.dropped.map((s) => s.employee)).toEqual(["c"]);
    expect([p.plannedHours, p.gapHours]).toEqual([16, 0]);
    // Short: all kept, the gap shown.
    expect(planDay(day, 30)).toMatchObject({ plannedHours: 23, gapHours: 7, dropped: [] });
    // Never below one shift on a day the pattern worked.
    expect(planDay(day, 0).kept).toHaveLength(1);
  });
});
