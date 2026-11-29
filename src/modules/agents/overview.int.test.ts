import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordUsage, saveUsageLimits } from "@/modules/usage/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentsOverview } from "./overview";
import { setAgentActionsPaused, updateAgent } from "./service";

/** The Agents overview (ADR-180). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-overview"));
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "MENU_MARGIN" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "MANUAL",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  for (const status of ["OPEN", "OPEN", "SCHEDULED"] as const)
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "PRICE_CHANGE",
        title: "Dish",
        status,
        ...(status === "SCHEDULED" ? { scheduledFor: new Date(Date.now() + 3_600_000) } : {}),
      },
    });
  await recordUsage(ctx.organizationId, "agent.days_on", 3, "MENU_MARGIN");
  await recordUsage(ctx.organizationId, "ai.input_tokens", 1200, "claude");
  await saveUsageLimits(ctx, { aiTokensPerMonth: "5000" });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("agents overview (ADR-180)", () => {
  it("shows each agent, what waits, this month and usage against the limits", async () => {
    await setAgentActionsPaused(ctx, true);
    const o = await agentsOverview(ctx);
    expect([o.waiting, o.scheduled, o.actionsPausedAt !== null]).toEqual([3, 0, true]);
    expect(o.usage).toMatchObject({ aiTokens: { used: 1200, limit: 5000 }, agentDays: 3 });
    const mm = o.agents.find((a) => a.kind === "MENU_MARGIN")!;
    expect(mm).toMatchObject({ enabled: true, autonomy: "SUGGEST", waiting: 3, agentDays: 3 });
    expect(mm.lastRun?.status).toBe("SUCCEEDED");
    expect(mm.month).toMatchObject({ runs: 1 });
    expect(o.agents.find((a) => a.kind === "DAILY_CLOSE")).toMatchObject({
      enabled: false,
      lastRun: null,
    });
    await setAgentActionsPaused(ctx, false);
  });

  it("shows others only their agents and no usage; nobody else at all", async () => {
    const analyst = (await addMember(ctx, "analyst", {}, "overview-analyst")).ctx;
    const o = await agentsOverview(analyst);
    expect(o.usage).toBeNull();
    expect(o.agents.map((a) => a.kind)).not.toContain("REPLENISHMENT");
    expect(o.agents.every((a) => a.agentDays === null)).toBe(true);
    const cook = (await addMember(ctx, "kitchen", {}, "overview-cook")).ctx;
    await expectAppError(agentsOverview(cook), "FORBIDDEN");
  });
});
