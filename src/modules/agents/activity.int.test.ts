import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentActivity, agentActivityCsv } from "./activity";
import { decideProposal, setAgentActionsPaused, stopScheduledAction, updateAgent } from "./service";

/** The agent activity timeline (ADR-188). */

let ctx: TenantContext;
let inspector: TenantContext;
let driver: TenantContext;
let other: TenantContext;
let jed: string;
let ruh: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-activity"));
  ({ ctx: other } = await createTenant("agent-activity-other"));
  jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  inspector = (
    await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: jed }, "activity-fs")
  ).ctx;
  driver = (await addMember(ctx, "driver", {}, "activity-driver")).ctx;

  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "ACT",
    runHour: "6",
    settings: {},
  });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
      findings: [
        { severity: "CRITICAL", code: "EXPIRED_STOCK", params: {} },
        { severity: "INFO", code: "X", params: {} },
      ],
    },
  });
  const proposal = (title: string, branchId: string, extra: object = {}) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId,
        ...extra,
      },
    });
  const later = new Date(Date.now() + 4 * 3600_000);
  const stopped = await proposal("Expired milk at Jeddah", jed, {
    status: "SCHEDULED",
    scheduledFor: later,
  });
  await stopScheduledAction(ctx, stopped.id);
  await proposal("Probe overdue at Jeddah", jed, {
    status: "APPROVED",
    scheduledFor: new Date(),
    actedByAgent: true,
    decidedAt: new Date(),
    decidedByUserId: ctx.userId,
  });
  const riyadh = await proposal("Expired cream at Riyadh", ruh);
  await decideProposal(ctx, riyadh.id, { decision: "REJECT", reason: "ALREADY_DONE" });
  await setAgentActionsPaused(ctx, true);
  await setAgentActionsPaused(ctx, false);
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("agent activity timeline (ADR-188)", () => {
  it("shows runs, proposals, actions, stops, decisions and settings to a settings manager", async () => {
    const a = await agentActivity(ctx);
    const types = a.events.map((e) => e.type);
    for (const t of [
      "RUN",
      "PROPOSED",
      "SCHEDULED",
      "STOPPED",
      "ACTED",
      "REJECTED",
      "SETTINGS_CHANGED",
      "ACTIONS_PAUSED",
      "ACTIONS_RESUMED",
    ])
      expect(types).toContain(t);
    expect(a.events.find((e) => e.type === "RUN")!.params).toEqual({
      findings: 2,
      critical: 1,
      proposals: 3,
    });
    const rejected = a.events.find((e) => e.type === "REJECTED")!;
    expect(rejected).toMatchObject({ title: "Expired cream at Riyadh", kind: "FOOD_SAFETY" });
    expect(rejected.params.reason).toBe("ALREADY_DONE");
    expect(a.people[rejected.actorUserId!]).toBeTruthy();
    expect(a.events.find((e) => e.type === "ACTED")!.actorUserId).toBeNull();
    expect(a.events.find((e) => e.type === "STOPPED")!.actorUserId).toBe(ctx.userId);
    // Newest first.
    const times = a.events.map((e) => e.at.getTime());
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });

  it("filters by branch, agent and event", async () => {
    const byBranch = await agentActivity(ctx, { branch: jed });
    expect(byBranch.branchId).toBe(jed);
    expect(new Set(byBranch.events.map((e) => e.title))).toEqual(
      new Set(["Expired milk at Jeddah", "Probe overdue at Jeddah"]),
    );
    expect(byBranch.events.some((e) => e.type === "RUN" || e.type === "ACTIONS_PAUSED")).toBe(
      false,
    );
    expect((await agentActivity(ctx, { agent: "REPLENISHMENT" })).events).toEqual([]);
    const rejected = await agentActivity(ctx, { type: "REJECTED" });
    expect(rejected.events.map((e) => e.type)).toEqual(["REJECTED"]);
    // Days before anything happened.
    expect((await agentActivity(ctx, { from: "2026-01-01", to: "2026-01-07" })).events).toEqual([]);
  });

  it("shows each person only what they could decide, and nothing to others", async () => {
    const a = await agentActivity(inspector);
    expect(a.events.some((e) => e.type === "RUN")).toBe(true);
    expect(a.events.some((e) => e.title.includes("Riyadh"))).toBe(false);
    expect(a.events.some((e) => e.type === "SETTINGS_CHANGED" || e.type === "ACTIONS_PAUSED")).toBe(
      false,
    );
    await expectAppError(agentActivity(driver), "FORBIDDEN");
    expect((await agentActivity(other)).events).toEqual([]);
  });

  it("exports the same feed as CSV", async () => {
    const csv = await agentActivityCsv(ctx, { type: "REJECTED" });
    const lines = csv.trim().split(/\r?\n/);
    expect(lines[0]).toBe("at,agent,event,title,by,proposal_kind,detail");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("FOOD_SAFETY,REJECTED,Expired cream at Riyadh");
    expect(lines[1]).toContain("reason=ALREADY_DONE");
  });
});
