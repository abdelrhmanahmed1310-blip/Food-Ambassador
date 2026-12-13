import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateAgent } from "@/modules/agents/service";
import { computeStatement } from "@/modules/billing/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { recordAgentDays } from "./service";

/** Agent-days switched on, for plans that charge per agent (ADR-179). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-days"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

const days = () =>
  getDb().usageDaily.findMany({
    where: { organizationId: ctx.organizationId, metric: "agent.days_on" },
    select: { dimension: true, quantity: true },
    orderBy: { dimension: "asc" },
  });

describe("agent-days (ADR-179)", () => {
  it("counts one a day for each agent switched on, by agent", async () => {
    expect(await recordAgentDays(ctx.organizationId)).toEqual({ agents: 0 });
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    await updateAgent(ctx, "MENU_MARGIN", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    await updateAgent(ctx, "FOOD_SAFETY", {
      enabled: false,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    expect(await recordAgentDays(ctx.organizationId)).toEqual({ agents: 2 });
    expect((await days()).map((d) => [d.dimension, Number(d.quantity)])).toEqual([
      ["DAILY_CLOSE", 1],
      ["MENU_MARGIN", 1],
    ]);
  });

  it("counts nothing while the agents module is off", async () => {
    await getDb().organization.update({
      where: { id: ctx.organizationId },
      data: { disabledFeatures: ["agents.center"] },
    });
    expect(await recordAgentDays(ctx.organizationId)).toEqual({ agents: 0 });
    await getDb().organization.update({
      where: { id: ctx.organizationId },
      data: { disabledFeatures: [] },
    });
  });

  it("is priced like any metered item: a monthly fee per agent, prorated by days", () => {
    // 100 a month per agent ≈ 3.3333 a day; two agents for the whole of a 30-day month.
    const s = computeStatement(
      {
        monthlyFee: "0",
        pricing: { "agent.days_on": { included: 0, unitPrice: "3.33333333", per: 1 } },
      },
      { "agent.days_on": 60 },
    );
    expect(s.lines.find((l) => l.metric === "agent.days_on")?.amount).toBe("200.00");
  });
});
