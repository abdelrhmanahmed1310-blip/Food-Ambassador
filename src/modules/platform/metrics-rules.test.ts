import { describe, expect, it } from "vitest";
import {
  activation,
  cohorts,
  daysToFirstValue,
  earliest,
  lastMonths,
  median,
  monthsBetween,
} from "./metrics-rules";

/** Platform success metric definitions (ADR-329). */

const d = (s: string) => new Date(`${s}T12:00:00Z`);

describe("platform success metrics (ADR-329)", () => {
  it("counts months and the earliest first record", () => {
    expect(lastMonths(d("2027-01-15"), 3)).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(monthsBetween("2026-11", "2027-01")).toBe(2);
    expect(earliest(null, d("2026-05-02"), d("2026-05-01"))?.toISOString().slice(0, 10)).toBe(
      "2026-05-01",
    );
    expect(earliest(null, undefined)).toBeNull();
  });

  it("activates only on first value within 30 days, and waits while the window is open", () => {
    expect(daysToFirstValue(d("2026-01-01"), d("2026-01-11"))).toBe(10);
    expect(activation(d("2026-01-01"), d("2026-01-11"), d("2026-06-01"))).toBe("ACTIVATED");
    expect(activation(d("2026-01-01"), d("2026-03-01"), d("2026-06-01"))).toBe("NOT_ACTIVATED");
    expect(activation(d("2026-05-20"), null, d("2026-06-01"))).toBe("PENDING");
    expect(activation(d("2026-01-01"), null, d("2026-06-01"))).toBe("NOT_ACTIVATED");
  });

  it("takes the median and cohort retention as shares of each cohort", () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
    const orgs = [
      { id: "a", createdAt: d("2026-11-03") },
      { id: "b", createdAt: d("2026-11-20") },
      { id: "c", createdAt: d("2026-12-01") },
    ];
    const active = new Map([
      ["a", new Set(["2026-11", "2026-12", "2027-01"])],
      ["b", new Set(["2026-11"])],
      ["c", new Set(["2027-01"])],
    ]);
    expect(cohorts(orgs, active, ["2026-11", "2026-12", "2027-01"])).toEqual([
      { month: "2026-11", size: 2, retained: [50, 50] },
      { month: "2026-12", size: 1, retained: [100] },
      { month: "2027-01", size: 0, retained: [] },
    ]);
  });
});
