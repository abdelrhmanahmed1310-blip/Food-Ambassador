import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { agentHealth, alertAgentHealth } from "./health";
import { agentsOverview } from "./overview";
import { updateAgent } from "./service";

/** Agent health (ADR-183). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-health"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

async function failedRuns(kind: "MENU_MARGIN" | "DAILY_CLOSE", n: number) {
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind },
  });
  for (let i = 0; i < n; i++)
    await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        trigger: "SCHEDULE",
        status: "FAILED",
        finishedAt: new Date(),
        error: "Test",
        startedAt: new Date(Date.now() - (n - i) * 60_000),
      },
    });
}

describe("agent health (ADR-183)", () => {
  it("flags two failed runs in a row, and a person who lost the access", async () => {
    await updateAgent(ctx, "MENU_MARGIN", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "0",
      settings: {},
    });
    await failedRuns("MENU_MARGIN", 2);
    // A daily close running as a manager who later left.
    const manager = await addMember(ctx, "branch_manager", {}, "health-manager");
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "0",
      settings: {},
    });
    const daily = await getDb().agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "DAILY_CLOSE" },
    });
    await getDb().agent.update({ where: { id: daily.id }, data: { runAsUserId: manager.user.id } });
    await getDb().organizationMembership.update({
      where: { id: manager.membership.id },
      data: { status: "REMOVED" },
    });
    await failedRuns("DAILY_CLOSE", 1);

    const health = await agentHealth(ctx.organizationId);
    expect(health.get("MENU_MARGIN")).toEqual(["FAILING"]);
    expect(health.get("DAILY_CLOSE")).toEqual(["NO_ACCESS"]);
    expect(health.has("FOOD_SAFETY")).toBe(false);
  });

  it("flags an agent that did not run at its slot, past the grace hours", async () => {
    // Two days later, with no run since: not running (and still failing).
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect((await agentHealth(ctx.organizationId, later)).get("MENU_MARGIN")).toEqual([
      "FAILING",
      "NOT_RUNNING",
    ]);
  });

  it("tells settings managers once a day, and shows it on the overview", async () => {
    await alertAgentHealth();
    await alertAgentHealth();
    const notes = await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "AGENT_HEALTH", userId: ctx.userId },
      select: { params: true },
    });
    expect(notes.map((n) => (n.params as { issue: string }).issue).sort()).toEqual([
      "FAILING",
      "NO_ACCESS",
    ]);
    const o = await agentsOverview(ctx);
    expect(o.agents.find((a) => a.kind === "MENU_MARGIN")?.health).toEqual(["FAILING"]);
  });
});
