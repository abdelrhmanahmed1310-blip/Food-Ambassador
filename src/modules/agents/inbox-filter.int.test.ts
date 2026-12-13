import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { listProposals, updateAgent } from "./service";

/** Inbox filters: agent, kind and branch (ADR-222). */

let ctx: TenantContext;
let ruhManager: TenantContext;
let jed: string;
let ruh: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-inbox-filter", { timeZone: "UTC" }));
  jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, {
      branchId: jed,
      code: "KIT",
      name: "Kitchen",
      type: "KITCHEN_STORE",
    })
  ).id;
  ruhManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ruh }, "filter-ruh")
  ).ctx;
  const db = getDb();
  const agentRun = async (kind: "FOOD_SAFETY" | "WASTE_EXPIRY") => {
    await updateAgent(ctx, kind, {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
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
        finishedAt: new Date(),
      },
    });
    return { agentId: agent.id, runId: run.id };
  };
  const fs = await agentRun("FOOD_SAFETY");
  const we = await agentRun("WASTE_EXPIRY");
  const proposal = (
    title: string,
    on: { agentId: string; runId: string },
    extra: { kind: string; branchId?: string; warehouseId?: string },
  ) =>
    db.agentProposal.create({
      data: { organizationId: ctx.organizationId, ...on, title, ...extra },
    });
  await proposal("NC Jeddah", fs, { kind: "RAISE_NC", branchId: jed });
  await proposal("NC Riyadh", fs, { kind: "RAISE_NC", branchId: ruh });
  await proposal("Roster Jeddah", fs, { kind: "ROSTER_REVIEW", branchId: jed });
  await proposal("Move from the kitchen", we, { kind: "TRANSFER", warehouseId: kitchen });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const titles = async (who: TenantContext, f: Record<string, string>) =>
  (await listProposals(who, { status: "OPEN", ...f })).items.map((p) => p.title).sort();

describe("inbox filters (ADR-222)", () => {
  it("narrows by agent, by kind and by branch, including the branch's warehouses", async () => {
    expect(await titles(ctx, {})).toHaveLength(4);
    expect(await titles(ctx, { agent: "WASTE_EXPIRY" })).toEqual(["Move from the kitchen"]);
    expect(await titles(ctx, { kind: "RAISE_NC" })).toEqual(["NC Jeddah", "NC Riyadh"]);
    expect(await titles(ctx, { branch: jed })).toEqual([
      "Move from the kitchen",
      "NC Jeddah",
      "Roster Jeddah",
    ]);
    expect(await titles(ctx, { branch: jed, kind: "RAISE_NC" })).toEqual(["NC Jeddah"]);
    const r = await listProposals(ctx, { status: "OPEN", agent: "FOOD_SAFETY", branch: ruh });
    expect(r.filter).toEqual({ agent: "FOOD_SAFETY", kind: null, branch: ruh, mine: false });
  });

  it("ignores a filter that isn't valid or a branch the person doesn't work in", async () => {
    const r = await listProposals(ruhManager, {
      status: "OPEN",
      agent: "NOT_AN_AGENT",
      kind: "DROP TABLE",
      branch: jed,
    });
    expect(r.filter).toEqual({ agent: null, kind: null, branch: null, mine: false });
    // Still only what the Riyadh manager could decide.
    expect(r.items.map((p) => p.title)).toEqual(["NC Riyadh"]);
  });
});
