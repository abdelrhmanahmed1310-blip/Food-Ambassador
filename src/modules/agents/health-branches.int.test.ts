import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentHealth, agentHealthDetail, alertAgentHealth } from "./health";
import { updateAgent } from "./service";

/** Health of a branch that runs at its own hour (ADR-208, ADR-211). */

let ctx: TenantContext;
let aaa: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-health-branches", { timeZone: "UTC" }));
  aaa = (await createBranch(ctx, { code: "AAA", name: "AAA", type: "RESTAURANT" })).id;
  await createBranch(ctx, { code: "BBB", name: "BBB", type: "RESTAURANT" });
  await updateAgent(ctx, "DAILY_CLOSE", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { branchOverrides: [{ branchId: aaa, runHour: "3" }] },
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("health of branch runs (ADR-211)", () => {
  it("checks a branch at its own hour on its own runs", async () => {
    const tomorrow = addDays(businessDate(ctx.timeZone), 1);
    const at = (hhmm: string, day = tomorrow) => new Date(`${day}T${hhmm}:00Z`);
    const db = getDb();
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "DAILY_CLOSE" },
    });
    // Switched on just before tomorrow, so earlier slots don't count.
    await db.agent.update({ where: { id: agent.id }, data: { updatedAt: at("00:00") } });
    const run = (
      startedAt: Date,
      opts: { branchId?: string; status?: "SUCCEEDED" | "FAILED"; manual?: boolean } = {},
    ) =>
      db.agentRun.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          branchId: opts.branchId ?? null,
          trigger: opts.manual ? "MANUAL" : "SCHEDULE",
          status: opts.status ?? "SUCCEEDED",
          startedAt,
          finishedAt: startedAt,
        },
      });
    const detail = async (when: Date) =>
      (await agentHealthDetail(ctx.organizationId, when)).get("DAILY_CLOSE");

    // 06:30: AAA's 03:00 run is past its grace and missing; the organization's 06:00 is not yet due.
    expect(await detail(at("06:30"))).toEqual({
      issues: [],
      branches: [{ branchId: aaa, code: "AAA", issues: ["NOT_RUNNING"] }],
    });
    expect((await agentHealth(ctx.organizationId, at("06:30"))).get("DAILY_CLOSE")).toEqual([
      "NOT_RUNNING",
    ]);
    await run(at("03:05"), { branchId: aaa });
    expect(await detail(at("06:30"))).toEqual({ issues: [], branches: [] });

    // 09:00: the organization run is missing; AAA's own run doesn't count for it.
    expect(await detail(at("09:00"))).toEqual({ issues: ["NOT_RUNNING"], branches: [] });
    await run(at("06:02"));
    expect(await detail(at("09:00"))).toEqual({ issues: [], branches: [] });

    // The day after: two failed runs for AAA.
    const next = addDays(tomorrow, 1);
    await run(at("03:01", next), { branchId: aaa, status: "FAILED" });
    await run(at("03:40", next), { branchId: aaa, status: "FAILED" });
    expect(await detail(at("05:30", next))).toEqual({
      issues: [],
      branches: [{ branchId: aaa, code: "AAA", issues: ["FAILING"] }],
    });

    // The day after that, a Run now covers AAA's missing run.
    const third = addDays(tomorrow, 2);
    await run(at("03:50", third), { branchId: aaa });
    await run(at("06:01", third));
    expect(await detail(at("05:30", addDays(third, 1)))).toMatchObject({
      branches: [{ code: "AAA", issues: ["NOT_RUNNING"] }],
    });
    await run(at("04:00", addDays(third, 1)), { manual: true });
    expect(await detail(at("05:30", addDays(third, 1)))).toEqual({ issues: [], branches: [] });

    // Alerts for a branch carry its code and their own key.
    await db.agentRun.deleteMany({ where: { agentId: agent.id, trigger: "MANUAL" } });
    const fifth = addDays(third, 2);
    await alertAgentHealth(at("05:30", fifth));
    const sent = await db.notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "AGENT_HEALTH", userId: ctx.userId },
    });
    expect(sent.map((n) => n.params)).toContainEqual({
      agent: "DAILY_CLOSE",
      issue: "NOT_RUNNING",
      scope: "branch",
      branch: "AAA",
    });
    await alertAgentHealth(at("05:45", fifth));
    expect(
      await db.notification.count({
        where: { organizationId: ctx.organizationId, kind: "AGENT_HEALTH", userId: ctx.userId },
      }),
    ).toBe(sent.length);
  });
});
