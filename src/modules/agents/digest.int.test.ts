import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { weekOverview, weeklyAgentDigest } from "./digest";
import { nextMonday, previousWeek } from "./digest-rules";
import { decideProposal, runAgentNow, setAgentWeekStart, updateAgent } from "./service";

/** The weekly agent digest (ADR-153). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-digest"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("weekly agent digest (ADR-153)", () => {
  it("tells each person last week's agent work and what waits for them, once", async () => {
    const monday = nextMonday(businessDate(ctx.timeZone));
    // Nothing set up yet: no digest.
    expect(await weeklyAgentDigest(ctx.organizationId, monday)).toEqual({
      members: 0,
      notified: 0,
      emailed: 0,
    });

    await updateAgent(ctx, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
    await runAgentNow(ctx, "DAILY_CLOSE");
    // A menu & margin run with one critical finding and three proposals.
    await updateAgent(ctx, "MENU_MARGIN", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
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
        findings: [
          { severity: "CRITICAL", code: "ABOVE_TARGET", params: {} },
          { severity: "INFO", code: "NO_TARGET", params: { count: 1 } },
        ],
      },
    });
    const proposals = await Promise.all(
      ["A", "B", "C"].map((t) =>
        db.agentProposal.create({
          data: {
            organizationId: ctx.organizationId,
            agentId: agent.id,
            runId: run.id,
            kind: "PRICE_CHANGE",
            title: `Dish ${t}`,
          },
        }),
      ),
    );
    await db.agentProposal.update({
      where: { id: proposals[0].id },
      data: { status: "APPROVED", decidedAt: new Date(), decidedByUserId: ctx.userId },
    });
    await decideProposal(ctx, proposals[1].id, { decision: "REJECT", reason: "BAD_TIMING" });

    // Not a Monday: nothing.
    const tuesday = new Date(`${monday}T00:00:00Z`);
    tuesday.setUTCDate(tuesday.getUTCDate() + 1);
    expect(await weeklyAgentDigest(ctx.organizationId, tuesday.toISOString().slice(0, 10))).toEqual(
      { members: 0, notified: 0, emailed: 0 },
    );

    const r = await weeklyAgentDigest(ctx.organizationId, monday);
    expect(r.notified).toBe(1);
    const n = await db.notification.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        kind: "AGENT_WEEKLY_DIGEST",
      },
    });
    expect(n.params).toMatchObject({
      runs: 2,
      failedRuns: 0,
      critical: 1,
      proposals: 3,
      approved: 1,
      rejected: 1,
      acted: 0,
      waiting: 1,
      // What needs them now, from the briefing (ADR-195).
      scheduled: 0,
      problems: 0,
      // No monthly value targets set (ADR-261).
      targets: 0,
      targetsMet: 0,
      // The two agent saves above, made in the week summed up (ADR-267).
      changes: 2,
    });
    expect((n.params as { oldest: number }).oldest).toBeGreaterThanOrEqual(0);
    expect(n.link).toBe(`/agents/week?week=${previousWeek(monday)!.from}`);
    // Once per week.
    expect((await weeklyAgentDigest(ctx.organizationId, monday)).notified).toBe(0);

    // The Weekly page shows the same week per agent, with its runs and proposals (ADR-158).
    const week = await weekOverview(ctx, businessDate(ctx.timeZone));
    expect(week.from).toBe(previousWeek(monday)!.from);
    expect(week.agents.find((a) => a.kind === "MENU_MARGIN")!.figures).toMatchObject({
      runs: 1,
      critical: 1,
      proposals: 3,
      approved: 1,
      rejected: 1,
    });
    expect(week.runs.map((r) => r.kind).sort()).toEqual(["DAILY_CLOSE", "MENU_MARGIN"]);
    expect(week.proposals.map((p) => p.title).sort()).toEqual(["Dish A", "Dish B", "Dish C"]);
  });

  it("follows the organization's week: Sunday to Saturday (ADR-173)", async () => {
    await expectAppError(setAgentWeekStart(ctx, "3"), "VALIDATION_FAILED");
    const cook = (await addMember(ctx, "kitchen", {}, "digest-week-cook")).ctx;
    await expectAppError(setAgentWeekStart(cook, "7"), "FORBIDDEN");
    await setAgentWeekStart(ctx, "7");
    const monday = nextMonday(businessDate(ctx.timeZone));
    const sunday = addDays(monday, 6);
    // Mondays no longer start the week; the Sunday after does.
    expect(await weeklyAgentDigest(ctx.organizationId, addDays(monday, 7))).toEqual({
      members: 0,
      notified: 0,
      emailed: 0,
    });
    await weeklyAgentDigest(ctx.organizationId, sunday);
    const n = await getDb().notification.findFirst({
      where: {
        organizationId: ctx.organizationId,
        kind: "AGENT_WEEKLY_DIGEST",
        dedupeKey: `agent-digest:${addDays(sunday, -7)}`,
      },
    });
    expect(n?.params).toMatchObject({ from: addDays(sunday, -7), to: addDays(sunday, -1) });
    // The Weekly page uses the same weeks.
    const week = await weekOverview(ctx, sunday);
    expect([week.from, week.to]).toEqual([sunday, addDays(sunday, 6)]);
    const audit = await getDb().auditEvent.count({
      where: { organizationId: ctx.organizationId, action: "agent.week_start_set" },
    });
    expect(audit).toBe(1);
    await setAgentWeekStart(ctx, "1");
  });
});
