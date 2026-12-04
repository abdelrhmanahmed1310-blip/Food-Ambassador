import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentsBriefing } from "./briefing";
import { expireStaleProposals } from "./expire";
import { updateAgent } from "./service";
import { snoozeProposal } from "./snooze";

/** The backlog in the briefing: overdue, snoozed, closed undecided (ADR-223). */

let ctx: TenantContext;
const ids: Record<string, string> = {};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-backlog", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24, expireAfterDays: 10 },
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
      finishedAt: hoursAgo(300),
    },
  });
  const proposal = async (key: string, createdAt: Date) => {
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId: jed,
          createdAt,
        },
      })
    ).id;
  };
  await proposal("Fresh", hoursAgo(2));
  await proposal("A day and a half", hoursAgo(36));
  await proposal("Three days", hoursAgo(72));
  await proposal("To snooze", hoursAgo(48));
  await proposal("Stale", hoursAgo(11 * 24));
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("the backlog in the briefing (ADR-223)", () => {
  it("counts those past their reminder hours, snoozed and closed undecided", async () => {
    await snoozeProposal(ctx, ids["To snooze"], { days: 3 });
    await expireStaleProposals();
    const b = await agentsBriefing(ctx, { days: 7 });
    expect(b.needsYou.waiting).toBe(3);
    expect(b.needsYou.overdue).toBe(2);
    expect(b.needsYou.overdueByAgent).toEqual([
      { agent: "FOOD_SAFETY", count: 2, hours: 24, oldestHours: 72 },
    ]);
    expect(b.needsYou.snoozed).toBe(1);
    expect(b.needsYou.closedUndecided).toBe(1);
    expect(b.needsYou.closedByAgent).toEqual([{ agent: "FOOD_SAFETY", count: 1 }]);
  });
});
