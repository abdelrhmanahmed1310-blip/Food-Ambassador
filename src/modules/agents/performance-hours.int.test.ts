import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentPerformance } from "./performance";
import { agentPerformanceCsv } from "./performance-export";
import { withinHoursPercent } from "./performance-rules";
import { updateAgent } from "./service";

/** Decisions made within the agent's reminder hours (ADR-230). */

let ctx: TenantContext;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

const setHours = (escalateAfterHours: number) =>
  updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-perf-hours", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  await setHours(24);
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
      finishedAt: hoursAgo(10),
    },
  });
  const made = hoursAgo(0.5);
  const proposal = (title: string, decidedAfterHours: number | null, extra: object = {}) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId,
        createdAt: new Date(made.getTime() - (decidedAfterHours ?? 0) * 3_600_000),
        ...(decidedAfterHours === null
          ? {}
          : { status: "APPROVED", decidedAt: made, decidedByUserId: ctx.userId }),
        ...extra,
      },
    });
  await proposal("Quick", 2);
  await proposal("Same day", 20);
  await proposal("Slow", 30, { status: "REJECTED", rejectionReason: "BAD_TIMING" });
  await proposal("Still open", null);
});

afterAll(async () => {
  await getDb().$disconnect();
});

// Two months, so proposals made a day before the 1st still count.
const foodSafety = async () =>
  (await agentPerformance(ctx, 2)).find((a) => a.kind === "FOOD_SAFETY")!;

describe("decided within the reminder hours (ADR-230)", () => {
  it("counts people's decisions made within the agent's hours", async () => {
    const a = await foodSafety();
    expect(a.totals.decisionsTimed).toBe(3);
    expect(a.totals.decidedWithinHours).toBe(2);
    expect(withinHoursPercent(a.totals.decidedWithinHours, a.totals.decisionsTimed)).toBe(67);
    const csv = await agentPerformanceCsv(ctx, 2);
    expect(csv.split("\n")[0]).toContain("decided_within_reminder_percent");
  });

  it("times nothing while the agent's reminders are off", async () => {
    await setHours(0);
    const a = await foodSafety();
    expect(a.totals.decisionsTimed).toBe(0);
    expect(withinHoursPercent(a.totals.decidedWithinHours, a.totals.decisionsTimed)).toBeNull();
  });
});
