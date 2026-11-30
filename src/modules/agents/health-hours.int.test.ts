import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentHealth } from "./health";
import { updateAgent } from "./service";

/** Agent health checks every hour of an agent that runs several times a day (ADR-183, ADR-191). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-health-hours", { timeZone: "UTC" }));
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    extraRunHours: ["11"],
    settings: {},
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("health of several runs a day (ADR-191)", () => {
  it("reports a missed extra hour, and clears once that hour has run", async () => {
    const tomorrow = addDays(businessDate(ctx.timeZone), 1);
    const at = (hhmm: string) => new Date(`${tomorrow}T${hhmm}:00Z`);
    const db = getDb();
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
    });
    const run = (startedAt: Date) =>
      db.agentRun.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          trigger: "SCHEDULE",
          status: "SUCCEEDED",
          startedAt,
          finishedAt: startedAt,
        },
      });
    await run(at("06:05"));
    // 14:00: the 11:00 run is past its two hours of grace and missing.
    expect((await agentHealth(ctx.organizationId, at("14:00"))).get("FOOD_SAFETY")).toEqual([
      "NOT_RUNNING",
    ]);
    // 12:00: still within the grace.
    expect((await agentHealth(ctx.organizationId, at("12:00"))).get("FOOD_SAFETY")).toEqual([]);
    await run(at("11:02"));
    expect((await agentHealth(ctx.organizationId, at("14:00"))).get("FOOD_SAFETY")).toEqual([]);
  });
});
