import { beforeAll, describe, expect, it } from "vitest";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentOutcomes } from "./outcomes-report";
import { listProposals, updateAgent } from "./service";

/** What became of approved agent proposals (ADR-245). */

let ctx: TenantContext;
let ncId: string;
let approvedId: string;
let goneId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-outcomes", { timeZone: "UTC" }));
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
  const nc = await raiseNonConformance(ctx, {
    branchId,
    title: "Fridge too warm",
    description: "Raised from an agent proposal",
    severity: "HIGH",
  });
  ncId = nc.id;
  const base = {
    organizationId: ctx.organizationId,
    agentId: agent.id,
    runId: run.id,
    kind: "RAISE_NC",
    status: "APPROVED" as const,
    branchId,
    decidedByUserId: ctx.userId,
    decidedAt: new Date(),
  };
  approvedId = (
    await db.agentProposal.create({
      data: { ...base, title: "Raise an NC", detail: { nonConformanceId: nc.id } },
    })
  ).id;
  goneId = (
    await db.agentProposal.create({
      data: {
        ...base,
        title: "Raise another NC",
        detail: { nonConformanceId: "00000000-0000-7000-8000-000000000000" },
      },
    })
  ).id;
});

describe("proposal outcomes", () => {
  it("shows what became of approved proposals in the inbox list", async () => {
    const r = await listProposals(ctx, { status: "APPROVED", mine: false });
    expect(r.outcomes[approvedId]).toEqual({
      state: "IN_PROGRESS",
      step: "NC_OPEN",
      ref: expect.stringMatching(/^NC-/),
      link: `food-safety/non-conformances/${ncId}`,
    });
    expect(r.outcomes[goneId]).toMatchObject({ state: "STOPPED", step: "DOCUMENT_GONE" });
  });

  it("follows the document as it moves on", async () => {
    await getDb().nonConformance.update({
      where: { id: ncId },
      data: { status: "CLOSED", closedAt: new Date(), closedByUserId: ctx.userId },
    });
    const r = await listProposals(ctx, { status: "APPROVED", mine: false });
    expect(r.outcomes[approvedId]).toMatchObject({ state: "DONE", step: "NC_CLOSED" });
  });

  it("tallies them per agent for the Performance page", async () => {
    const tally = await agentOutcomes(ctx);
    expect(tally.find((t) => t.kind === "FOOD_SAFETY")).toEqual({
      kind: "FOOD_SAFETY",
      done: 1,
      inProgress: 0,
      stopped: 1,
    });
    expect(tally.find((t) => t.kind === "REPLENISHMENT")).toMatchObject({ done: 0 });
  });
});
