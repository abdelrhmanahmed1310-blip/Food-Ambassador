import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { retryScheduledAgent, updateAgent } from "./service";

/** A failed scheduled run tried once more (ADR-213). */

let ctx: TenantContext;
let agentId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-retry"));
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  agentId = (
    await getDb().agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
    })
  ).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("retrying a failed scheduled run (ADR-213)", () => {
  it("runs again as a retry, unless it has run since or is switched off", async () => {
    const db = getDb();
    const failedAt = new Date(Date.now() - 60 * 60_000);
    await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId,
        trigger: "SCHEDULE",
        status: "FAILED",
        error: "connection terminated",
        startedAt: failedAt,
        finishedAt: failedAt,
      },
    });
    const [retried] = await retryScheduledAgent(ctx.organizationId, agentId, failedAt);
    expect(retried.status).toBe("SUCCEEDED");
    const run = await db.agentRun.findUniqueOrThrow({ where: { id: retried.runId } });
    expect(run.trigger).toBe("RETRY");

    // It has run successfully since: nothing to retry.
    expect(await retryScheduledAgent(ctx.organizationId, agentId, failedAt)).toEqual([]);

    // Switched off by then: nothing either.
    const later = new Date();
    await updateAgent(ctx, "FOOD_SAFETY", {
      enabled: false,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    expect(await retryScheduledAgent(ctx.organizationId, agentId, later)).toEqual([]);
  });
});
