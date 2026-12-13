import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { assignProposal } from "./assign";
import { agentsBriefing } from "./briefing";
import { agentsOverview } from "./overview";
import { updateAgent } from "./service";
import { snoozeProposal } from "./snooze";
import { teamWorkload } from "./workload";

/** Who has what (ADR-228). */

let ctx: TenantContext;
let jedA: TenantContext;
let jedB: TenantContext;
const ids: Record<string, string> = {};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-workload", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const member = async (label: string) =>
    (await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: jed }, label)).ctx;
  jedA = await member("workload-a");
  jedB = await member("workload-b");
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24 },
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
  for (const [key, h] of [
    ["A old", 40],
    ["A new", 2],
    ["B new", 3],
    ["Nobody", 1],
    ["B snoozed", 50],
  ] as const)
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId: jed,
          createdAt: hoursAgo(h),
        },
      })
    ).id;
  await assignProposal(ctx, ids["A old"], { userId: jedA.userId });
  await assignProposal(ctx, ids["A new"], { userId: jedA.userId });
  await assignProposal(ctx, ids["B new"], { userId: jedB.userId });
  await assignProposal(ctx, ids["B snoozed"], { userId: jedB.userId });
  await snoozeProposal(ctx, ids["B snoozed"], { days: 3 });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("who has what (ADR-228)", () => {
  it("counts each teammate's open proposals for settings managers, the busiest first", async () => {
    const w = await teamWorkload(ctx);
    expect(w!.people.map((p) => [p.userId, p.count, p.overdue, p.oldestHours >= 39])).toEqual([
      [jedA.userId, 2, 1, true],
      [jedB.userId, 1, 0, false],
    ]);
    expect(w!.people.every((p) => p.name.length > 0)).toBe(true);
    expect(w!.unassigned).toBe(1);
    expect((await agentsOverview(ctx)).workload).toEqual(w);
  });

  it("is for settings managers only; the briefing counts it without names", async () => {
    expect(await teamWorkload(jedA)).toBeNull();
    expect((await agentsOverview(jedA)).workload).toBeNull();
    expect((await agentsBriefing(jedA)).handedOn).toBeNull();
    expect((await agentsBriefing(ctx)).handedOn).toEqual({
      people: 2,
      proposals: 3,
      overdue: 1,
      toNoOne: 1,
    });
  });
});
