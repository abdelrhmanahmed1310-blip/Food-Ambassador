import { describe, expect, it } from "vitest";
import { dueSlot, mayRunSeveralTimes, runKey, runSlots } from "./schedule-rules";

describe("several runs a day (ADR-191)", () => {
  it("lists every hour once, earliest first", () => {
    expect(runSlots(6, [15, 6, 11])).toEqual([6, 11, 15]);
    expect(runSlots(14, [])).toEqual([14]);
  });
  it("is due for the latest hour that has come", () => {
    const slots = [6, 11, 15];
    expect(dueSlot(slots, 5)).toBeNull();
    expect(dueSlot(slots, 6)).toBe(6);
    expect(dueSlot(slots, 12)).toBe(11);
    expect(dueSlot(slots, 23)).toBe(15);
  });
  it("keeps the once-a-day key for the first hour and adds the hour for the others", () => {
    expect(runKey("a1", "2026-11-30", [6, 15], 6)).toBe("agents.run:a1:2026-11-30");
    expect(runKey("a1", "2026-11-30", [6, 15], 15)).toBe("agents.run:a1:2026-11-30:15");
  });
  it("is only for agents whose findings change during the day", () => {
    expect(mayRunSeveralTimes("FOOD_SAFETY")).toBe(true);
    expect(mayRunSeveralTimes("DAILY_CLOSE")).toBe(false);
    expect(mayRunSeveralTimes("MENU_MARGIN")).toBe(false);
  });
});
