import { describe, expect, it } from "vitest";
import {
  DEFAULT_TARGETS,
  escalationDue,
  priorityOf,
  responseState,
  targetsFrom,
  targetsSchema,
} from "./priority-rules";

const raisedAt = new Date("2026-12-01T08:00:00Z");
const at = (hours: number) => new Date(raisedAt.getTime() + hours * 3_600_000);

describe("risk priority (ADR-301)", () => {
  it("follows the recorded severity", () => {
    expect(priorityOf("CRITICAL")).toBe("P1");
    expect(priorityOf("HIGH")).toBe("P2");
    expect(priorityOf("MEDIUM")).toBe("P3");
    expect(priorityOf("LOW")).toBe("P4");
  });

  it("uses the organization's targets over the defaults", () => {
    const t = targetsFrom([
      { priority: "P2", respondHours: 2, resolveDays: 2 },
      { priority: "X", respondHours: 9, resolveDays: 9 },
    ]);
    expect(t.P2).toEqual({ respondHours: 2, resolveDays: 2 });
    expect(t.P1).toEqual(DEFAULT_TARGETS.P1);
  });

  it("is late to respond only while still open, late to resolve until closed", () => {
    const p1 = { severity: "CRITICAL" as const, raisedAt };
    expect(responseState({ ...p1, status: "OPEN" }, DEFAULT_TARGETS, at(0.5)).responseLate).toBe(
      false,
    );
    const late = responseState({ ...p1, status: "OPEN" }, DEFAULT_TARGETS, at(2));
    expect(late).toMatchObject({ priority: "P1", responseLate: true, resolveLate: false });
    expect(late.respondBy).toEqual(at(1));
    const answered = responseState({ ...p1, status: "INVESTIGATING" }, DEFAULT_TARGETS, at(30));
    expect(answered).toMatchObject({ responseLate: false, resolveLate: true });
    expect(responseState({ ...p1, status: "CLOSED" }, DEFAULT_TARGETS, at(30)).resolveLate).toBe(
      false,
    );
  });

  it("escalates each step once, and can go straight to the second", () => {
    const s = (status: string, h: number) =>
      responseState({ severity: "CRITICAL", status, raisedAt }, DEFAULT_TARGETS, at(h));
    expect(escalationDue(s("OPEN", 0.5), 0)).toBeNull();
    expect(escalationDue(s("OPEN", 2), 0)).toBe(1);
    expect(escalationDue(s("OPEN", 2), 1)).toBeNull();
    expect(escalationDue(s("OPEN", 30), 1)).toBe(2);
    expect(escalationDue(s("INVESTIGATING", 30), 0)).toBe(2);
    expect(escalationDue(s("OPEN", 30), 2)).toBeNull();
  });

  it("checks targets: within range, respond before resolve, urgent never slower", () => {
    const ok = {
      P1: { respondHours: "1", resolveDays: "1" },
      P2: { respondHours: "4", resolveDays: "3" },
      P3: { respondHours: "24", resolveDays: "7" },
      P4: { respondHours: "72", resolveDays: "30" },
    };
    expect(targetsSchema.safeParse(ok).success).toBe(true);
    expect(
      targetsSchema.safeParse({ ...ok, P4: { respondHours: "800", resolveDays: "30" } }).success,
    ).toBe(false);
    expect(
      targetsSchema.safeParse({ ...ok, P3: { respondHours: "200", resolveDays: "7" } }).success,
    ).toBe(false);
    expect(
      targetsSchema.safeParse({ ...ok, P1: { respondHours: "8", resolveDays: "1" } }).success,
    ).toBe(false);
  });
});
