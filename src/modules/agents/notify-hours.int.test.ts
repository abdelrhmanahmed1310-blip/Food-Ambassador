import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { assignProposal, notifyAssignedLater } from "./assign";
import { escalateWaitingProposals } from "./escalate";
import { alertAgentHealth } from "./health";
import { setAgentNotifyHours, updateAgent } from "./service";

/** Agent notices only in the organization's hours (ADR-225). */

let ctx: TenantContext;
let jed: TenantContext;
let proposalId: string;
const today = new Date().toISOString().slice(0, 10);
const at = (hhmm: string) => new Date(`${today}T${hhmm}:00Z`);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-notify-hours", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  jed = (await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId }, "hours-jed"))
    .ctx;
  const db = getDb();
  const agentOf = async (kind: "FOOD_SAFETY" | "MENU_MARGIN") => {
    await updateAgent(ctx, kind, {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "0",
      settings: {},
    });
    return db.agent.findFirstOrThrow({ where: { organizationId: ctx.organizationId, kind } });
  };
  const fs = await agentOf("FOOD_SAFETY");
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: fs.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(at("00:00").getTime() - 40 * 3_600_000),
    },
  });
  proposalId = (
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: fs.id,
        runId: run.id,
        kind: "RAISE_NC",
        title: "Old one",
        branchId,
        createdAt: new Date(at("00:00").getTime() - 30 * 3_600_000),
      },
    })
  ).id;
  // A failing agent: its last two runs failed.
  const mm = await agentOf("MENU_MARGIN");
  for (const h of [1, 2])
    await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: mm.id,
        trigger: "SCHEDULE",
        status: "FAILED",
        startedAt: new Date(at("00:00").getTime() + h * 60_000),
        finishedAt: new Date(at("00:00").getTime() + h * 60_000),
        error: "boom",
      },
    });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const count = (kind: string, userId = ctx.userId) =>
  getDb().notification.count({ where: { organizationId: ctx.organizationId, kind, userId } });

describe("agent notice hours (ADR-225)", () => {
  it("are set by settings managers, both or neither, not the same hour", async () => {
    await expectAppError(setAgentNotifyHours(jed, { from: "8", until: "22" }), "FORBIDDEN");
    await expectAppError(setAgentNotifyHours(ctx, { from: "8", until: "" }), "VALIDATION_FAILED");
    await expectAppError(setAgentNotifyHours(ctx, { from: "8", until: "8" }), "VALIDATION_FAILED");
    await setAgentNotifyHours(ctx, { from: "8", until: "22" });
  });

  it("hold reminders and health alerts back until the hours start", async () => {
    await escalateWaitingProposals(at("03:00"));
    await alertAgentHealth(at("03:00"));
    expect(await count("AGENT_PROPOSALS_WAITING_DAILY")).toBe(0);
    expect(await count("AGENT_HEALTH")).toBe(0);

    await escalateWaitingProposals(at("09:00"));
    await alertAgentHealth(at("09:00"));
    expect(await count("AGENT_PROPOSALS_WAITING_DAILY")).toBeGreaterThan(0);
    expect(await count("AGENT_HEALTH")).toBeGreaterThan(0);
  });

  it("hold a hand-on notice back as a job, sent when the hours start", async () => {
    // Hours that leave out the present hour.
    const h = new Date().getUTCHours();
    await setAgentNotifyHours(ctx, { from: String((h + 1) % 24), until: String((h + 2) % 24) });
    await assignProposal(ctx, proposalId, { userId: jed.userId });
    expect(await count("AGENT_PROPOSAL_ASSIGNED", jed.userId)).toBe(0);
    const job = await getDb().job.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "agents.notifyAssigned" },
    });
    expect(job.runAt.getUTCHours()).toBe((h + 1) % 24);
    expect(job.runAt.getTime()).toBeGreaterThan(Date.now());

    await notifyAssignedLater(job.payload as Record<string, unknown>);
    expect(await count("AGENT_PROPOSAL_ASSIGNED", jed.userId)).toBe(1);
    // Run again (or after it was handed back): nothing more.
    await notifyAssignedLater(job.payload as Record<string, unknown>);
    expect(await count("AGENT_PROPOSAL_ASSIGNED", jed.userId)).toBe(1);
    // Ran by hand here: leave no due job for other tests' job runs.
    await getDb().job.delete({ where: { id: job.id } });
  });
});
