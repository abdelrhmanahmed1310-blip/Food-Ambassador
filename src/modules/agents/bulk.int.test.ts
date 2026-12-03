import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposals, stopScheduledActions } from "./bulk";
import { updateAgent } from "./service";

/** Deciding several proposals of one kind together (ADR-219). */

let ctx: TenantContext;
let jedManager: TenantContext;
const ids: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-bulk", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  jedManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: jed }, "bulk-jed")
  ).ctx;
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
    },
  });
  const proposal = async (key: string, branchId: string, kind = "RAISE_NC") => {
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind,
          title: key,
          branchId,
        },
      })
    ).id;
  };
  await proposal("Jeddah 1", jed);
  await proposal("Jeddah 2", jed);
  await proposal("Jeddah 3", jed);
  await proposal("Riyadh 1", ruh);
  await proposal("Roster", jed, "ROSTER_REVIEW");
  const scheduled = async (key: string, branchId: string) => {
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId,
          status: "SCHEDULED",
          scheduledFor: new Date(Date.now() + 3_600_000),
        },
      })
    ).id;
  };
  await scheduled("Due Jeddah 1", jed);
  await scheduled("Due Jeddah 2", jed);
  await scheduled("Due Riyadh", ruh);
});

afterAll(async () => {
  await getDb().$disconnect();
});

const statusOf = async (key: string) =>
  (await getDb().agentProposal.findUniqueOrThrow({ where: { id: ids[key] } })).status;

describe("deciding several proposals together (ADR-219)", () => {
  it("refuses proposals of different kinds, and a rejection without a reason", async () => {
    await expectAppError(
      decideProposals(ctx, {
        ids: [ids["Jeddah 1"], ids.Roster],
        decision: "REJECT",
        reason: "NOT_NEEDED",
      }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      decideProposals(ctx, { ids: [ids["Jeddah 1"], ids["Jeddah 2"]], decision: "REJECT" }),
      "VALIDATION_FAILED",
    );
    await expectAppError(
      decideProposals(ctx, { ids: [], decision: "REJECT", reason: "NOT_NEEDED" }),
      "VALIDATION_FAILED",
    );
    expect(await statusOf("Jeddah 1")).toBe("OPEN");
  });

  it("decides each on its own: those the person may decide go ahead, the others are listed", async () => {
    const r = await decideProposals(jedManager, {
      ids: [ids["Jeddah 1"], ids["Jeddah 2"], ids["Riyadh 1"]],
      decision: "REJECT",
      reason: "ALREADY_DONE",
      note: "Handled at the morning check",
    });
    expect(r.decided).toEqual([ids["Jeddah 1"], ids["Jeddah 2"]]);
    expect(r.failed).toEqual([
      expect.objectContaining({ id: ids["Riyadh 1"], title: "Riyadh 1", code: "FORBIDDEN" }),
    ]);
    const decided = await getDb().agentProposal.findUniqueOrThrow({
      where: { id: ids["Jeddah 2"] },
    });
    expect(decided).toMatchObject({
      status: "REJECTED",
      rejectionReason: "ALREADY_DONE",
      decisionNote: "Handled at the morning check",
      decidedByUserId: jedManager.userId,
    });
    expect(await statusOf("Riyadh 1")).toBe("OPEN");
  });

  it("reports one already decided and still decides the rest", async () => {
    const r = await decideProposals(ctx, {
      ids: [ids["Jeddah 1"], ids["Jeddah 3"], ids["Jeddah 3"]],
      decision: "REJECT",
      reason: "NOT_NEEDED",
    });
    expect(r.decided).toEqual([ids["Jeddah 3"]]);
    expect(r.failed.map((f) => [f.title, f.code])).toEqual([
      ["Jeddah 1", "BUSINESS_RULE_VIOLATION"],
    ]);
  });
});

describe("stopping several scheduled actions together (ADR-220)", () => {
  it("stops each on its own: back to open and audited; the others are listed", async () => {
    const r = await stopScheduledActions(jedManager, {
      ids: [ids["Due Jeddah 1"], ids["Due Jeddah 2"], ids["Due Riyadh"], ids["Roster"]],
    });
    expect(r.stopped).toEqual([ids["Due Jeddah 1"], ids["Due Jeddah 2"]]);
    expect(r.failed.map((f) => [f.title, f.code])).toEqual([
      ["Due Riyadh", "FORBIDDEN"],
      ["Roster", "BUSINESS_RULE_VIOLATION"],
    ]);
    expect(await statusOf("Due Jeddah 1")).toBe("OPEN");
    expect(await statusOf("Due Riyadh")).toBe("SCHEDULED");
    const audits = await getDb().auditEvent.count({
      where: {
        organizationId: ctx.organizationId,
        action: "agent.action_stopped",
        actorUserId: jedManager.userId,
      },
    });
    expect(audits).toBe(2);
  });

  it("refuses an empty list and an unknown proposal", async () => {
    await expectAppError(stopScheduledActions(ctx, { ids: [] }), "VALIDATION_FAILED");
    await expectAppError(
      stopScheduledActions(ctx, { ids: ["01900000-0000-7000-8000-000000000000"] }),
      "NOT_FOUND",
    );
  });
});
