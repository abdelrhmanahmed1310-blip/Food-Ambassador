import { describe, expect, it } from "vitest";
import {
  activityCsvRow,
  activityWindow,
  NOTABLE,
  tallyActivity,
  proposalEvents,
  sortActivity,
  type ActivityEvent,
} from "./activity-rules";

describe("activity window (ADR-188)", () => {
  it("defaults to the last 7 days, never the future, at most 92 days", () => {
    expect(activityWindow({}, "2026-11-30")).toEqual({ from: "2026-11-24", to: "2026-11-30" });
    expect(activityWindow({ from: "2026-11-01", to: "2027-01-01" }, "2026-11-30")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(activityWindow({ from: "2025-01-01", to: "2026-11-30" }, "2026-11-30")).toEqual({
      from: "2026-08-31",
      to: "2026-11-30",
    });
    expect(activityWindow({ from: "2026-11-29", to: "2026-11-20" }, "2026-11-30")).toEqual({
      from: "2026-11-20",
      to: "2026-11-20",
    });
    expect(activityWindow({ from: "nope", to: 5 }, "2026-11-30")).toEqual({
      from: "2026-11-24",
      to: "2026-11-30",
    });
  });
});

describe("proposal events (ADR-188)", () => {
  const start = new Date("2026-11-24T00:00:00Z");
  const end = new Date("2026-12-01T00:00:00Z");
  const p = {
    id: "p1",
    kind: "TRANSFER",
    title: "Move milk",
    status: "APPROVED",
    createdAt: new Date("2026-11-25T06:00:00Z"),
    decidedAt: new Date("2026-11-25T10:00:00Z"),
    decidedByUserId: "u1",
    actedByAgent: true,
    scheduledFor: new Date("2026-11-25T10:00:00Z"),
    rejectionReason: null,
    agentKind: "WASTE_EXPIRY" as const,
  };
  it("shows made, scheduled and done by the agent, with no person", () => {
    expect(proposalEvents(p, start, end).map((e) => [e.type, e.actorUserId])).toEqual([
      ["PROPOSED", null],
      ["SCHEDULED", null],
      ["ACTED", null],
    ]);
  });
  it("shows a person's decision, the reason, and only what falls in the days", () => {
    const rejected = {
      ...p,
      status: "REJECTED",
      actedByAgent: false,
      scheduledFor: null,
      rejectionReason: "WRONG_AMOUNT",
      createdAt: new Date("2026-11-20T06:00:00Z"),
    };
    expect(proposalEvents(rejected, start, end)).toEqual([
      expect.objectContaining({
        type: "REJECTED",
        actorUserId: "u1",
        params: { proposal: "TRANSFER", reason: "WRONG_AMOUNT" },
      }),
    ]);
    expect(proposalEvents({ ...rejected, status: "SUPERSEDED" }, start, end)).toEqual([]);
  });
  it("shows a proposal closed undecided, by no person (ADR-218)", () => {
    const expired = {
      ...p,
      status: "EXPIRED",
      actedByAgent: false,
      scheduledFor: null,
      decidedAt: null,
      decidedByUserId: null,
      createdAt: new Date("2026-11-01T06:00:00Z"),
      expiredAt: new Date("2026-11-27T09:00:00Z"),
    };
    expect(proposalEvents(expired, start, end)).toEqual([
      expect.objectContaining({
        type: "EXPIRED",
        actorUserId: null,
        params: { proposal: "TRANSFER" },
      }),
    ]);
  });
});

describe("sorting and CSV (ADR-188)", () => {
  const e = (key: string, at: string, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
    key,
    at: new Date(at),
    type: "RUN",
    kind: "REPLENISHMENT",
    title: "",
    actorUserId: null,
    params: {},
    link: null,
    ...extra,
  });
  it("puts the newest first with a fixed order for ties", () => {
    expect(
      sortActivity([
        e("b", "2026-11-25T00:00:00Z"),
        e("c", "2026-11-26T00:00:00Z"),
        e("a", "2026-11-25T00:00:00Z"),
      ]).map((x) => x.key),
    ).toEqual(["c", "a", "b"]);
  });
  it("writes who did it, the agent or nobody for organization-wide events", () => {
    expect(
      activityCsvRow(
        e("x", "2026-11-25T08:00:00Z", {
          type: "REJECTED",
          title: "PO 12",
          actorUserId: "u1",
          params: { proposal: "PURCHASE_ORDER", reason: "WRONG_AMOUNT" },
        }),
        "Sara",
      ),
    ).toEqual([
      "2026-11-25T08:00:00.000Z",
      "REPLENISHMENT",
      "REJECTED",
      "PO 12",
      "Sara",
      "PURCHASE_ORDER",
      "reason=WRONG_AMOUNT",
    ]);
    expect(activityCsvRow(e("y", "2026-11-25T08:00:00Z"), null)[4]).toBe("agent");
    expect(
      activityCsvRow(
        e("z", "2026-11-25T08:00:00Z", { kind: null, type: "ACTIONS_PAUSED" }),
        null,
      )[4],
    ).toBe("");
  });
});

describe("briefing tallies (ADR-192)", () => {
  const ev = (type: ActivityEvent["type"], kind: ActivityEvent["kind"]): ActivityEvent => ({
    key: `${type}:${kind}`,
    at: new Date("2026-11-30T08:00:00Z"),
    type,
    kind,
    title: "",
    actorUserId: null,
    params: {},
    link: null,
  });
  it("counts per agent, leaves out quiet agents and organization-wide events", () => {
    const events = [
      ev("RUN", "FOOD_SAFETY"),
      ev("RUN", "FOOD_SAFETY"),
      ev("RUN_FAILED", "FOOD_SAFETY"),
      ev("ACTED", "FOOD_SAFETY"),
      ev("REJECTED", "REPLENISHMENT"),
      ev("SCHEDULED", "REPLENISHMENT"),
      ev("ACTIONS_PAUSED", null),
    ];
    expect(tallyActivity(events, ["REPLENISHMENT", "DAILY_CLOSE", "FOOD_SAFETY"])).toEqual([
      {
        agent: "REPLENISHMENT",
        runs: 0,
        failedRuns: 0,
        proposed: 0,
        approved: 0,
        rejected: 1,
        actedByAgent: 0,
        stopped: 0,
      },
      {
        agent: "FOOD_SAFETY",
        runs: 2,
        failedRuns: 1,
        proposed: 0,
        approved: 0,
        rejected: 0,
        actedByAgent: 1,
        stopped: 0,
      },
    ]);
    expect([...NOTABLE].includes("RUN")).toBe(false);
  });
});
