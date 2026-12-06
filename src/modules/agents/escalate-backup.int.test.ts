import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import {
  addMember,
  createTenant,
  createUser,
  expectAppError,
} from "../../../test/support/factories";
import { escalateWaitingProposals } from "./escalate";
import { updateAgent } from "./service";
import { agentSettingsView } from "./settings-io";

/** A named backup for the second reminder (ADR-229). */

let ctx: TenantContext;
let backup: TenantContext;
let ruh: TenantContext;
const now = new Date();

const save = (backupUserId: string) =>
  updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24, escalateBackupUserId: backupUserId },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-escalate-backup", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruhId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  backup = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: jed }, "backup-jed")
  ).ctx;
  ruh = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ruhId }, "backup-ruh")
  ).ctx;
  await save(backup.userId);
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
      finishedAt: new Date(now.getTime() - 60 * 3_600_000),
    },
  });
  await db.agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind: "RAISE_NC",
      title: "Two days old",
      branchId: jed,
      createdAt: new Date(now.getTime() - 50 * 3_600_000),
    },
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const stages = async (userId: string) =>
  (
    await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, userId, kind: "AGENT_PROPOSALS_WAITING_DAILY" },
      select: { params: true },
    })
  )
    // The highest stage each daily notice told them about (ADR-232).
    .map((n) => Number((n.params as { byAgent: string }).byAgent.split(":")[1]))
    .sort();

describe("a backup for the second reminder (ADR-229)", () => {
  it("must be an active member", async () => {
    const stranger = await createUser("backup-stranger");
    await expectAppError(save(stranger.id), "BUSINESS_RULE_VIOLATION");
    await expectAppError(save("not-an-id"), "VALIDATION_FAILED");
  });

  it("gets the second reminder alongside settings managers", async () => {
    await escalateWaitingProposals(now);
    // The backup could decide it: told as a decider and as backup, in one notice at stage 2.
    expect(await stages(backup.userId)).toEqual([2]);
    expect(await stages(ctx.userId)).toEqual([2]);
  });

  it("is left out while they couldn't decide those proposals", async () => {
    await save(ruh.userId);
    await escalateWaitingProposals(new Date(now.getTime() + 86_400_000));
    expect(await stages(ruh.userId)).toEqual([]);
  });
});

describe("reminder settings, readably (ADR-233)", () => {
  it("shows the hours, closing days and backup by name", async () => {
    await save(backup.userId);
    const view = (await agentSettingsView(ctx)).find((a) => a.agent === "FOOD_SAFETY")!;
    expect(view.reminders).toEqual({
      remindAfterHours: 24,
      secondReminderAfterHours: 48,
      closeUndecidedAfterDays: 0,
      backup: "Test backup-jed",
    });
  });
});
