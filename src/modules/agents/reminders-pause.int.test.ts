import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { escalateWaitingProposals } from "./escalate";
import { expireStaleProposals } from "./expire";
import { agentControls, setAgentRemindersPause, updateAgent } from "./service";

/** Pausing reminders and closing, e.g. through a holiday closure (ADR-236). */

let ctx: TenantContext;
let jed: TenantContext;
let proposalId: string;
const today = businessDate("UTC");

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-reminders-pause", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  jed = (await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId }, "pause-jed"))
    .ctx;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24, expireAfterDays: 10 },
  });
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
      finishedAt: new Date(Date.now() - 20 * 86_400_000),
    },
  });
  proposalId = (
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title: "Eleven days old",
        branchId,
        createdAt: new Date(Date.now() - 11 * 86_400_000),
      },
    })
  ).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

const reminders = () =>
  getDb().notification.count({
    where: { organizationId: ctx.organizationId, kind: "AGENT_PROPOSALS_WAITING_DAILY" },
  });
const status = async () =>
  (await getDb().agentProposal.findUniqueOrThrow({ where: { id: proposalId } })).status;

describe("pausing reminders and closing (ADR-236)", () => {
  it("is for settings managers, from tomorrow up to 60 days ahead", async () => {
    await expectAppError(setAgentRemindersPause(jed, { until: addDays(today, 3) }), "FORBIDDEN");
    await expectAppError(setAgentRemindersPause(ctx, { until: today }), "BUSINESS_RULE_VIOLATION");
    await expectAppError(
      setAgentRemindersPause(ctx, { until: addDays(today, 61) }),
      "BUSINESS_RULE_VIOLATION",
    );
  });

  it("sends no reminders and closes nothing until that day", async () => {
    const r = await setAgentRemindersPause(ctx, { until: addDays(today, 3) });
    expect(r.pausedUntil).toEqual(new Date(`${addDays(today, 3)}T00:00:00Z`));
    expect((await agentControls(ctx)).remindersPausedUntil).toEqual(r.pausedUntil);
    await escalateWaitingProposals();
    await expireStaleProposals();
    expect(await reminders()).toBe(0);
    expect(await status()).toBe("OPEN");
  });

  it("carries on after the day, or when resumed", async () => {
    await escalateWaitingProposals(new Date(`${addDays(today, 3)}T09:00:00Z`));
    expect(await reminders()).toBeGreaterThan(0);
    await setAgentRemindersPause(ctx, { until: "" });
    expect((await agentControls(ctx)).remindersPausedUntil).toBeNull();
    await expireStaleProposals();
    expect(await status()).toBe("EXPIRED");
  });
});
