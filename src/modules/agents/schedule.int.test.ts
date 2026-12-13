import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant, expectAppError } from "../../../test/support/factories";
import { dueAgents, listAgents, updateAgent } from "./service";
import { agentSettingsView, updateAgentSettings } from "./settings-io";

/** Several runs a day (ADR-191). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-schedule"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

const save = (kind: "FOOD_SAFETY" | "MENU_MARGIN", extraRunHours: unknown[]) =>
  updateAgent(ctx, kind, {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    extraRunHours,
    settings: {},
  });
const due = async (hour: number) =>
  (await dueAgents(new Date(), () => ({ date: "2026-11-30", hour }))).filter(
    (a) => a.organizationId === ctx.organizationId,
  );

describe("several runs a day (ADR-191)", () => {
  it("runs at its extra hours with a separate job key for each", async () => {
    await save("FOOD_SAFETY", ["15", "11", "6", "15"]);
    expect((await listAgents(ctx)).find((a) => a.kind === "FOOD_SAFETY")!.extraRunHours).toEqual([
      11, 15,
    ]);
    expect(await due(5)).toEqual([]);
    expect((await due(7)).map((a) => [a.slot, a.dedupeKey.split(":").length])).toEqual([[6, 3]]);
    const late = await due(16);
    expect(late.map((a) => a.slot)).toEqual([15]);
    expect(late[0].dedupeKey).toMatch(/:2026-11-30:15$/);
  });

  it("refuses more hours for agents that run once a day, or more than three", async () => {
    await expectAppError(save("MENU_MARGIN", ["15"]), "BUSINESS_RULE_VIOLATION");
    await expectAppError(save("FOOD_SAFETY", ["7", "8", "9", "10"]), "BUSINESS_RULE_VIOLATION");
    // The database holds the same limits.
    await expect(
      getDb().agent.updateMany({
        where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
        data: { extraRunHours: [7, 8, 9, 10] },
      }),
    ).rejects.toThrow();
  });

  it("reads and changes the hours over MCP", async () => {
    const view = (await agentSettingsView(ctx)).find((a) => a.agent === "FOOD_SAFETY")!;
    expect(view.extraRunHours).toEqual([11, 15]);
    const after = await updateAgentSettings(ctx, "FOOD_SAFETY", { extraRunHours: [] });
    expect(after.extraRunHours).toEqual([]);
    expect((await due(16)).map((a) => a.slot)).toEqual([6]);
  });
});
