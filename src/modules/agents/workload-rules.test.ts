import { describe, expect, it } from "vitest";
import { workloadOf } from "./workload-rules";

describe("workload per teammate (ADR-228)", () => {
  const now = new Date("2027-03-04T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
  it("counts per person, past reminder hours and the oldest; the busiest first", () => {
    const hours = new Map([
      ["FOOD_SAFETY", 24],
      ["WIN_BACK", 0],
    ]);
    const p = (who: string | null, kind: string, h: number) => ({
      assignedToUserId: who,
      agentKind: kind,
      createdAt: ago(h),
      snoozedUntil: null,
    });
    expect(
      workloadOf(
        [
          p("u1", "FOOD_SAFETY", 30),
          p("u2", "FOOD_SAFETY", 5),
          p("u2", "FOOD_SAFETY", 26.5),
          // Reminders off: never past them.
          p("u2", "WIN_BACK", 300),
          p(null, "FOOD_SAFETY", 50),
          p(null, "FOOD_SAFETY", 1),
        ],
        hours,
        now,
      ),
    ).toEqual({
      people: [
        { userId: "u2", count: 3, overdue: 1, oldestHours: 300 },
        { userId: "u1", count: 1, overdue: 1, oldestHours: 30 },
      ],
      unassigned: 2,
    });
  });
});
