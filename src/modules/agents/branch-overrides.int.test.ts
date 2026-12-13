import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createRegister } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { runDailyClose } from "./daily-close";
import { readSettings } from "./rules";
import {
  dueAgents,
  explainAgentRun,
  getRun,
  previewAgent,
  runAgent,
  runAgentNow,
  listRuns,
  runScheduledAgent,
  updateAgent,
} from "./service";
import { activityBranches, agentActivity } from "./activity";
import { agentsBriefing } from "./briefing";
import { agentSettingsView, updateAgentSettings } from "./settings-io";

/** Per-branch agent settings (ADR-190). */

let ctx: TenantContext;
const ids: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("branch-overrides", { timeZone: "Asia/Riyadh" }));
  const yesterday = addDays(businessDate(ctx.timeZone), -1);
  const db = getDb();
  for (const code of ["AAA", "BBB", "CCC"]) {
    const branchId = (await createBranch(ctx, { code, name: code, type: "RESTAURANT" })).id;
    ids[code] = branchId;
    const warehouseId = (
      await createWarehouse(ctx, { branchId, code: `W${code}`, name: code, type: "MAIN" })
    ).id;
    const register = await createRegister(ctx, {
      branchId,
      warehouseId,
      code: `T${code}`,
      name: code,
    });
    // Every till closed yesterday 5.00 short.
    await db.posShift.create({
      data: {
        organizationId: ctx.organizationId,
        number: `S-${code}`,
        registerId: register.id,
        status: "CLOSED",
        openingFloat: "0",
        openedByUserId: ctx.userId,
        openedAt: new Date(`${yesterday}T06:00:00Z`),
        expectedCash: "100",
        countedCash: "95",
        cashDifference: "-5",
        closedByUserId: ctx.userId,
        closedAt: new Date(`${yesterday}T09:00:00Z`),
      },
    });
  }
});

afterAll(async () => {
  await getDb().$disconnect();
});

const cashFindings = (findings: Array<{ code: string; params: Record<string, unknown> }>) =>
  findings.filter((f) => f.code.includes("CASH")).map((f) => f.params.branch);

describe("per-branch agent settings (ADR-190)", () => {
  it("runs each branch with its own thresholds and leaves out branches switched off", async () => {
    // 10.00 of tolerance for the organization; BBB reports any difference above 1.00; CCC is off.
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {
        cashTolerance: "10",
        branchOverrides: [
          { branchId: ids.BBB, cashTolerance: "1" },
          { branchId: ids.CCC, off: true },
        ],
      },
    });
    const run = await getRun(ctx, (await runAgentNow(ctx, "DAILY_CLOSE")).runId);
    expect(run.status).toBe("SUCCEEDED");
    const summary = run.summary as { branches: number; figures: Array<{ code: string }> };
    expect(summary.branches).toBe(2);
    expect(summary.figures.map((f) => f.code).sort()).toEqual(["AAA", "BBB"]);
    expect(cashFindings(run.findings)).toEqual(["BBB"]);
    // The preview splits the same way.
    const preview = await previewAgent(ctx, "DAILY_CLOSE");
    expect(cashFindings(preview.findings)).toEqual(["BBB"]);
  });

  it("reads and writes branch exceptions by branch code over MCP", async () => {
    const view = (await agentSettingsView(ctx)).find((a) => a.agent === "DAILY_CLOSE")!;
    expect(view.settings.branchOverrides).toEqual([
      { branch: "BBB", off: false, cashTolerance: "1" },
      { branch: "CCC", off: true },
    ]);
    const after = await updateAgentSettings(ctx, "DAILY_CLOSE", {
      settings: { branchOverrides: [{ branch: "AAA", cashTolerance: "2" }] },
    });
    expect(after.settings.branchOverrides).toEqual([
      { branch: "AAA", off: false, cashTolerance: "2" },
    ]);
    const run = await getRun(ctx, (await runAgentNow(ctx, "DAILY_CLOSE")).runId);
    expect(cashFindings(run.findings)).toEqual(["AAA"]);
  });

  it("keeps the chosen branches within the agent's person's access", async () => {
    // A branch manager at AAA switches the agent on for BBB only: AAA is theirs, BBB is not.
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ids.AAA }, "bo-mgr")
    ).ctx;
    const run = (branchIds: string[]) =>
      runDailyClose(manager, readSettings("DAILY_CLOSE", { branchIds }), null, () => {});
    expect((await run([ids.BBB])).summary.branches).toBe(0);
    expect(cashFindings((await run([ids.AAA, ids.BBB])).findings)).toEqual(["AAA"]);
  });

  it("runs a branch at its own hour, and the others without it (ADR-208)", async () => {
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { cashTolerance: "0", branchOverrides: [{ branchId: ids.AAA, runHour: "3" }] },
    });
    const due = async (hour: number) =>
      (await dueAgents(new Date(), () => ({ date: "2026-11-30", hour }))).filter(
        (a) => a.organizationId === ctx.organizationId,
      );
    // At 04:00 only AAA is due; from 06:00 the others too, as a separate job.
    expect((await due(4)).map((a) => a.scope)).toEqual([{ branchId: ids.AAA }]);
    const later = await due(7);
    expect(later.map((a) => a.scope)).toEqual([{ rest: true }, { branchId: ids.AAA }]);
    expect(new Set(later.map((a) => a.dedupeKey)).size).toBe(2);

    const db = getDb();
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "DAILY_CLOSE" },
    });
    const [own] = await runScheduledAgent(ctx.organizationId, agent.id, ctx.userId, {
      branchId: ids.AAA,
    });
    const ownRun = await getRun(ctx, own.runId);
    expect(ownRun.branchId).toBe(ids.AAA);
    expect(
      (ownRun.summary as { figures: Array<{ code: string }> }).figures.map((f) => f.code),
    ).toEqual(["AAA"]);
    // The organization's catch-up counts only organization runs: earlier tests here
    // already checked yesterday for all branches, so it has nothing left to check.
    expect(
      await runScheduledAgent(ctx.organizationId, agent.id, ctx.userId, { rest: true }),
    ).toEqual([]);
    // Run for the rest, it leaves AAA out.
    const rest = await runAgent(ctx.organizationId, agent.id, "SCHEDULE", ctx.userId, {
      scope: { rest: true },
    });
    const restRun = await getRun(ctx, rest.runId);
    expect(restRun.branchId).toBeNull();
    expect(
      (restRun.summary as { figures: Array<{ code: string }> }).figures.map((f) => f.code).sort(),
    ).toEqual(["BBB", "CCC"]);

    // The Runs page and the activity timeline show which branch a run was for (ADR-210).
    const all = await listRuns(ctx);
    expect(all.find((r) => r.id === own.runId)?.branch?.code).toBe("AAA");
    expect(all.find((r) => r.id === rest.runId)?.branch).toBeNull();
    const forAaa = await listRuns(ctx, { branch: ids.AAA });
    expect(forAaa.map((r) => r.id)).toEqual([own.runId]);
    const orgWide = await listRuns(ctx, { branch: "ORG" });
    expect(orgWide.map((r) => r.id)).toContain(rest.runId);
    expect(orgWide.every((r) => r.branchId === null)).toBe(true);
    const timeline = await agentActivity(ctx, { branch: ids.AAA, type: "RUN" });
    const runEvents = timeline.events.filter((e) => e.type === "RUN");
    expect(runEvents.map((e) => e.params.branch)).toEqual(["AAA"]);

    // A manager of BBB sees organization runs and BBB's, not AAA's own run (ADR-212).
    const { ctx: bbb } = await addMember(
      ctx,
      "branch_manager",
      { scopeType: "BRANCH", branchId: ids.BBB },
      "bo-mgr-bbb",
    );
    const theirs = await listRuns(bbb);
    expect(theirs.map((r) => r.id)).toContain(rest.runId);
    expect(theirs.map((r) => r.id)).not.toContain(own.runId);
    expect(await listRuns(bbb, { branch: ids.AAA })).toEqual([]);
    await expect(getRun(bbb, own.runId)).rejects.toThrow();
    // Within the organization run, only BBB's figures and findings (ADR-214).
    const theirView = await getRun(bbb, rest.runId);
    expect(theirView.partial).toBe(true);
    expect(theirView.explanation).toBeNull();
    expect(
      (theirView.summary as { figures: Array<{ code: string }> }).figures.map((f) => f.code),
    ).toEqual(["BBB"]);
    expect(theirView.findings.every((f) => !f.branchId || f.branchId === ids.BBB)).toBe(true);
    // Explained for BBB only, once the assistant is on (ADR-216); here it is off.
    await expect(explainAgentRun(bbb, rest.runId)).rejects.toThrow(/not switched on/);
    // The owner sees the whole run.
    const whole = await getRun(ctx, rest.runId);
    expect(whole.partial).toBe(false);
    // The activity counts the same as the run page, for each of them (ADR-215).
    const runLine = async (who: TenantContext) =>
      (await agentActivity(who, { type: "RUN" })).events.find((e) => e.key === `${rest.runId}:RUN`)
        ?.params;
    expect((await runLine(ctx))?.findings).toBe(whole.findings.length);
    expect((await runLine(bbb))?.findings).toBe(theirView.findings.length);
    expect((await runLine(bbb))?.proposals).toBe(theirView.proposals.length);
    expect(theirView.findings.length).toBeLessThan(whole.findings.length);
    const seen = await agentActivity(bbb, { type: "RUN" });
    expect(seen.events.some((e) => e.params.branch === "AAA")).toBe(false);
    // A branch outside their reach is no filter at all, not a window into it.
    const asked = await agentActivity(bbb, { branch: ids.AAA, type: "RUN" });
    expect(asked.branchId).toBeNull();
    expect(asked.events.some((e) => e.params.branch === "AAA")).toBe(false);
    expect((await activityBranches(bbb)).map((b) => b.code)).toEqual(["BBB"]);
    expect((await agentsBriefing(bbb)).yourBranches).toEqual(["BBB"]);
    expect((await agentsBriefing(ctx)).yourBranches).toBeUndefined();
  });
});
