import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { escalateWaitingProposals } from "./escalate";
import { updateAgent } from "./service";

/** Proposals left waiting are brought to the deciders, then to settings managers (ADR-217). */

let ctx: TenantContext;
let jedManager: string;
let ruhManager: string;
const now = new Date();
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-escalate", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  jedManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: jed }, "esc-jed")
  ).user.id;
  ruhManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ruh }, "esc-ruh")
  ).user.id;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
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
      finishedAt: hoursAgo(60),
    },
  });
  const proposal = (title: string, createdAt: Date) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId: jed,
        createdAt,
      },
    });
  await proposal("Fresh", hoursAgo(2));
  await proposal("A day old", hoursAgo(30));
  await proposal("Two days old", hoursAgo(50));
});

afterAll(async () => {
  await getDb().$disconnect();
});

const notices = (userId: string) =>
  getDb().notification.findMany({
    where: { organizationId: ctx.organizationId, kind: "AGENT_PROPOSALS_WAITING", userId },
    select: { params: true, link: true },
    orderBy: { createdAt: "asc" },
  });

describe("proposals left waiting (ADR-217)", () => {
  it("tells the deciders after the hours and settings managers after twice that, once a day", async () => {
    await escalateWaitingProposals(now);
    await escalateWaitingProposals(now);

    const jed = await notices(jedManager);
    expect(jed).toEqual([
      {
        params: { agent: "FOOD_SAFETY", count: 2, hours: 24, stage: 1 },
        link: "/agents/inbox",
      },
    ]);
    // The Riyadh manager can't decide a Jeddah proposal.
    expect(await notices(ruhManager)).toEqual([]);
    // The owner can decide them and manages settings: both notices.
    const owner = (await notices(ctx.userId)).map((n) => n.params);
    expect(owner).toEqual(
      expect.arrayContaining([
        { agent: "FOOD_SAFETY", count: 2, hours: 24, stage: 1 },
        { agent: "FOOD_SAFETY", count: 1, hours: 48, stage: 2 },
      ]),
    );
    expect(owner).toHaveLength(2);
  });

  it("reminds again the next day, and never when the hours are 0", async () => {
    const tomorrow = new Date(now.getTime() + 86_400_000);
    await escalateWaitingProposals(tomorrow);
    expect(await notices(jedManager)).toHaveLength(2);

    await updateAgent(ctx, "FOOD_SAFETY", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { escalateAfterHours: 0 },
    });
    await escalateWaitingProposals(new Date(now.getTime() + 2 * 86_400_000));
    expect(await notices(jedManager)).toHaveLength(2);
    expect(await notices(ctx.userId)).toHaveLength(4);
  });
});
