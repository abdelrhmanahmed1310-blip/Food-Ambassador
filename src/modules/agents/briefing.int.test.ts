import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentsBriefing } from "./briefing";
import { decideProposal, updateAgent } from "./service";

/** The agents briefing (ADR-192). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-briefing"));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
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
    },
  });
  const proposal = (title: string, extra: object = {}) =>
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
  await proposal("Older", { createdAt: new Date(Date.now() - 30 * 3600_000) });
  await proposal("Newer");
  await proposal("Due soon", {
    status: "SCHEDULED",
    scheduledFor: new Date(Date.now() + 2 * 3600_000),
  });
  const r = await proposal("Not needed");
  await decideProposal(ctx, r.id, { decision: "REJECT", reason: "NOT_NEEDED" });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("agents briefing (ADR-192)", () => {
  it("says what waits, what the agents will do, and what happened, in one call", async () => {
    const b = await agentsBriefing(ctx);
    expect(b.actionsPaused).toBe(false);
    expect(b.needsYou.waiting).toBe(2);
    expect(b.needsYou.oldest.map((p) => p.title)).toEqual(["Older", "Newer"]);
    expect(b.needsYou.oldest[0].waitingHours).toBeGreaterThanOrEqual(29);
    expect(b.agentWillDo).toMatchObject({ scheduled: 1, next: [{ title: "Due soon" }] });
    // Settings managers also see this month's use of the limits (ADR-202).
    expect(b.limits).toMatchObject({
      aiTokens: { used: expect.any(Number) },
      agentActions: { used: expect.any(Number) },
      byAgent: expect.any(Array),
    });
    expect(b.switchedOn).toEqual([
      {
        agent: "FOOD_SAFETY",
        autonomy: "ACT",
        lastRun: expect.objectContaining({ status: "SUCCEEDED" }),
      },
    ]);
    expect(b.lastDays.byAgent).toEqual([
      expect.objectContaining({ agent: "FOOD_SAFETY", runs: 1, rejected: 1 }),
    ]);
    expect(b.lastDays.notable).toEqual([
      expect.objectContaining({
        event: "REJECTED",
        title: "Not needed",
        by: "you",
        reason: "NOT_NEEDED",
      }),
    ]);
  });

  it("is only for people who may see agents, and stays within a month", async () => {
    const driver = (await addMember(ctx, "driver", {}, "briefing-driver")).ctx;
    await expectAppError(agentsBriefing(driver), "FORBIDDEN");
    // Others who see agents do not see the limits.
    const inspector = (await addMember(ctx, "food_safety", {}, "briefing-fs")).ctx;
    expect((await agentsBriefing(inspector)).limits).toBeNull();
    const b = await agentsBriefing(ctx, { days: 400 });
    expect(b.lastDays.from < b.lastDays.to).toBe(true);
    const span = (Date.parse(b.lastDays.to) - Date.parse(b.lastDays.from)) / 86_400_000 + 1;
    expect(span).toBe(31);
  });
});
