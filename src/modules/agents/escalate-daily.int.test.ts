import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { escalateWaitingProposals } from "./escalate";
import {
  notificationPreferences,
  saveNotificationPreferences,
} from "@/modules/notifications/service";
import { updateAgent } from "./service";

/** One combined reminder a day per person (ADR-232). */

let ctx: TenantContext;
let branchId: string;
const now = new Date();
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const agentRun: Record<string, { agentId: string; runId: string }> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-escalate-daily", { timeZone: "UTC" }));
  branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const db = getDb();
  for (const kind of ["FOOD_SAFETY", "MENU_MARGIN"] as const) {
    await updateAgent(ctx, kind, {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { escalateAfterHours: 24 },
    });
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind },
    });
    const run = await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        trigger: "SCHEDULE",
        status: "SUCCEEDED",
        finishedAt: hoursAgo(60),
      },
    });
    agentRun[kind] = { agentId: agent.id, runId: run.id };
  }
});

afterAll(async () => {
  await getDb().$disconnect();
});

const propose = (kind: "FOOD_SAFETY" | "MENU_MARGIN", hours: number) =>
  getDb().agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      ...agentRun[kind],
      kind: kind === "FOOD_SAFETY" ? "RAISE_NC" : "PRICE_CHANGE",
      title: `${kind} ${hours}h`,
      branchId: kind === "FOOD_SAFETY" ? branchId : null,
      createdAt: hoursAgo(hours),
    },
  });

const notices = async () =>
  (
    await getDb().notification.findMany({
      where: {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        kind: "AGENT_PROPOSALS_WAITING_DAILY",
      },
      orderBy: { createdAt: "asc" },
      select: { params: true },
    })
  ).map((n) => n.params);

describe("one combined reminder (ADR-232)", () => {
  it("lists every agent in one notice", async () => {
    await propose("FOOD_SAFETY", 30);
    await propose("MENU_MARGIN", 30);
    await escalateWaitingProposals(now);
    await escalateWaitingProposals(now);
    expect(await notices()).toEqual([
      {
        total: 2,
        agents: 2,
        hours: 24,
        undecided: 0,
        byAgent: "FOOD_SAFETY:1:1,MENU_MARGIN:1:1",
      },
    ]);
  });

  it("sends another the same day only when something new becomes due", async () => {
    await propose("MENU_MARGIN", 50);
    await escalateWaitingProposals(now);
    await escalateWaitingProposals(now);
    const all = await notices();
    expect(all).toHaveLength(2);
    expect(all[1]).toEqual({
      total: 3,
      agents: 2,
      hours: 48,
      undecided: 1,
      byAgent: "FOOD_SAFETY:1:1,MENU_MARGIN:2:2",
    });
  });
});

describe("reminder history per proposal (ADR-235)", () => {
  it("records when each proposal was last brought to people, and at which stage", async () => {
    const rows = await getDb().agentProposal.findMany({
      where: { organizationId: ctx.organizationId },
      select: { title: true, lastRemindedAt: true, lastReminderStage: true },
      orderBy: { title: "asc" },
    });
    expect(rows.map((r) => [r.title, r.lastReminderStage, r.lastRemindedAt?.getTime()])).toEqual([
      ["FOOD_SAFETY 30h", 1, now.getTime()],
      ["MENU_MARGIN 30h", 1, now.getTime()],
      ["MENU_MARGIN 50h", 2, now.getTime()],
    ]);
  });

  it("isn't moved on by a run that sends nothing new", async () => {
    // A second later: the same day, so the same notice (an hour could cross midnight).
    const later = new Date(now.getTime() + 1_000);
    await escalateWaitingProposals(later);
    const row = await getDb().agentProposal.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, title: "FOOD_SAFETY 30h" },
    });
    expect(row.lastRemindedAt?.getTime()).toBe(now.getTime());
  });
});

describe("a personal opt-out (ADR-237)", () => {
  it("lists only kinds still sent, and stops the daily reminder for that person", async () => {
    const prefs = await notificationPreferences(ctx);
    const kinds = prefs.map((p) => p.kind);
    expect(kinds).toContain("AGENT_PROPOSALS_WAITING_DAILY");
    expect(kinds).not.toContain("AGENT_PROPOSALS_WAITING");

    await saveNotificationPreferences(ctx, {
      on: kinds.filter((k) => k !== "AGENT_PROPOSALS_WAITING_DAILY"),
    });
    const before = (await notices()).length;
    // The next day: due again, but switched off for this person.
    await escalateWaitingProposals(new Date(now.getTime() + 86_400_000));
    expect(await notices()).toHaveLength(before);
  });
});
