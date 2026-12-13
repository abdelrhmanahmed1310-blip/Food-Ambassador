import { beforeAll, describe, expect, it } from "vitest";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { updateAgent } from "./service";
import { remindStuckOutcomes } from "./stuck-outcomes";

/** Approved proposals whose document is stuck (ADR-249). */

let ctx: TenantContext;
let ncId: string;
let proposalId: string;
const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
const notices = () =>
  getDb().notification.findMany({
    where: { organizationId: ctx.organizationId, kind: "AGENT_OUTCOME_STUCK" },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("stuck-outcomes", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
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
      finishedAt: new Date(),
      findings: [],
    },
  });
  ncId = (
    await raiseNonConformance(ctx, {
      branchId,
      title: "Fridge too warm",
      description: "Raised from an agent proposal",
      severity: "HIGH",
    })
  ).id;
  const base = {
    organizationId: ctx.organizationId,
    agentId: agent.id,
    runId: run.id,
    kind: "RAISE_NC",
    status: "APPROVED" as const,
    branchId,
    decidedByUserId: ctx.userId,
  };
  proposalId = (
    await db.agentProposal.create({
      data: {
        ...base,
        title: "Fridge too warm",
        decidedAt: daysAgo(15),
        detail: { nonConformanceId: ncId },
      },
    })
  ).id;
  // Approved two days ago: not stuck yet.
  await db.agentProposal.create({
    data: {
      ...base,
      title: "Recent one",
      decidedAt: daysAgo(2),
      detail: { nonConformanceId: ncId },
    },
  });
});

describe("stuck outcome reminders", () => {
  it("tells the person who approved it, once per step", async () => {
    await remindStuckOutcomes(now);
    const sent = await notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      userId: ctx.userId,
      entityType: "agent_proposal",
      entityId: proposalId,
      link: `/food-safety/non-conformances/${ncId}`,
      params: { title: "Fridge too warm", days: 15, ref: expect.stringMatching(/^NC-/) },
    });
    await remindStuckOutcomes(now);
    expect(await notices()).toHaveLength(1);
  });

  it("waits while reminders are paused, and stops once the document is done", async () => {
    const db = getDb();
    await db.notification.deleteMany({
      where: { organizationId: ctx.organizationId, kind: "AGENT_OUTCOME_STUCK" },
    });
    await db.organization.update({
      where: { id: ctx.organizationId },
      data: { agentRemindersPausedUntil: new Date(now.getTime() + 86_400_000) },
    });
    await remindStuckOutcomes(now);
    expect(await notices()).toHaveLength(0);
    await db.organization.update({
      where: { id: ctx.organizationId },
      data: { agentRemindersPausedUntil: null },
    });
    await db.nonConformance.update({
      where: { id: ncId },
      data: { status: "CLOSED", closedAt: new Date(), closedByUserId: ctx.userId },
    });
    await remindStuckOutcomes(now);
    expect(await notices()).toHaveLength(0);
  });
});
