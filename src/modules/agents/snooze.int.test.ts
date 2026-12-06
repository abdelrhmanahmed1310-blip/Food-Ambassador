import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentActivity } from "./activity";
import { escalateWaitingProposals } from "./escalate";
import { expireStaleProposals } from "./expire";
import { listProposals, updateAgent } from "./service";
import { snoozeProposal } from "./snooze";
import { addDays, businessDate } from "@/modules/inventory/rules";

/** Snoozing a proposal (ADR-221). */

let ctx: TenantContext;
let ruhManager: TenantContext;
const ids: Record<string, string> = {};
const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-snooze", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  ruhManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ruh }, "snooze-ruh")
  ).ctx;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24, expireAfterDays: 14 },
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
      finishedAt: daysAgo(20),
    },
  });
  const proposal = async (key: string, createdAt: Date, extra: object = {}) => {
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId: jed,
          createdAt,
          ...extra,
        },
      })
    ).id;
  };
  await proposal("Old", daysAgo(15));
  await proposal("Two days", daysAgo(2));
  await proposal("Decided", daysAgo(2), { status: "REJECTED", decidedAt: daysAgo(1) });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const titles = async (snoozed = false) =>
  (await listProposals(ctx, { status: "OPEN", snoozed }, now)).items.map((p) => p.title).sort();

describe("snoozing proposals (ADR-221)", () => {
  it("only for open proposals, by whoever could decide them, for 1, 3 or 7 days", async () => {
    await expectAppError(snoozeProposal(ruhManager, ids.Old, { days: 3 }), "FORBIDDEN");
    await expectAppError(snoozeProposal(ctx, ids.Decided, { days: 3 }), "BUSINESS_RULE_VIOLATION");
    await expectAppError(snoozeProposal(ctx, ids.Old, { days: 5 }), "VALIDATION_FAILED");
  });

  it("takes it out of the inbox, reminders and closing until it wakes", async () => {
    const r = await snoozeProposal(ctx, ids.Old, { days: 3 }, now);
    expect(r.snoozedUntil).toEqual(new Date(now.getTime() + 3 * 86_400_000));
    await snoozeProposal(ctx, ids["Two days"], { days: 1 }, now);

    expect(await titles()).toEqual([]);
    expect(await titles(true)).toEqual(["Old", "Two days"]);
    expect((await listProposals(ctx, { status: "OPEN" }, now)).snoozedCount).toBe(2);

    // No reminder and not closed while snoozed, though both are past their hours and days.
    await escalateWaitingProposals(now);
    await expireStaleProposals(now);
    expect(
      await getDb().notification.count({
        where: { organizationId: ctx.organizationId, kind: "AGENT_PROPOSALS_WAITING_DAILY" },
      }),
    ).toBe(0);
    expect((await getDb().agentProposal.findUniqueOrThrow({ where: { id: ids.Old } })).status).toBe(
      "OPEN",
    );

    // The snooze shows in the activity, by the person.
    const activity = await agentActivity(ctx, {});
    expect(
      activity.events.filter((e) => e.type === "SNOOZED").map((e) => [e.title, e.actorUserId]),
    ).toEqual(expect.arrayContaining([["Old", ctx.userId]]));
  });

  it("comes back when the time is up, waiting afresh from then, or when woken", async () => {
    // Two days later: the one-day snooze is over, back in the inbox; the other still snoozed.
    const later = new Date(now.getTime() + 2 * 86_400_000);
    expect((await listProposals(ctx, { status: "OPEN" }, later)).items.map((p) => p.title)).toEqual(
      ["Two days"],
    );
    // Woken by hand.
    const r = await snoozeProposal(ctx, ids.Old, { days: 0 }, now);
    expect(r.snoozedUntil).toBeNull();
    expect(await titles()).toEqual(["Old"]);
  });
});

describe("snoozing until a date (ADR-231)", () => {
  const today = businessDate("UTC", now);
  it("comes back at the start of that day, from tomorrow up to 30 days ahead", async () => {
    const r = await snoozeProposal(ctx, ids.Old, { until: addDays(today, 30) }, now);
    expect(r.snoozedUntil).toEqual(new Date(`${addDays(today, 30)}T00:00:00Z`));
    const tomorrow = await snoozeProposal(ctx, ids.Old, { until: addDays(today, 1) }, now);
    expect(tomorrow.snoozedUntil).toEqual(new Date(`${addDays(today, 1)}T00:00:00Z`));
  });

  it("refuses today, past 30 days and a date that isn't one", async () => {
    await expectAppError(
      snoozeProposal(ctx, ids.Old, { until: today }, now),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      snoozeProposal(ctx, ids.Old, { until: addDays(today, 31) }, now),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(snoozeProposal(ctx, ids.Old, { until: "soon" }, now), "VALIDATION_FAILED");
  });
});
