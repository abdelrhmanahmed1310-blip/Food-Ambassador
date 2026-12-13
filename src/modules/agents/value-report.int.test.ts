import { beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { updateAgent } from "./service";
import { agentValue } from "./value-report";

/** What the agents found or saved, month by month (ADR-252). */

let ctx: TenantContext;
const branches: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-value", { timeZone: "UTC" }));
  await updateAgent(ctx, "INVOICE_MATCHING", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "INVOICE_MATCHING" },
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
  const p = (status: "APPROVED" | "REJECTED" | "OPEN", total: string, decidedAt: Date | null) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "CREDIT_REQUEST",
        status,
        title: `Credit ${total}`,
        detail: { total, currency: "SAR" },
        decidedAt,
      },
    });
  const now = new Date();
  // Stock moved before expiry at two branches (ADR-258).
  await updateAgent(ctx, "WASTE_EXPIRY", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const waste = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "WASTE_EXPIRY" },
  });
  const wasteRun = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: waste.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: now,
      findings: [],
    },
  });
  for (const [code, value] of [
    ["JED", "80.00"],
    ["RUH", "20.00"],
  ] as const) {
    const branchId = (await createBranch(ctx, { code, name: code, type: "RESTAURANT" })).id;
    branches[code] = branchId;
    const warehouseId = (
      await createWarehouse(ctx, { branchId, code: `${code}-W`, name: code, type: "MAIN" })
    ).id;
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: waste.id,
        runId: wasteRun.id,
        kind: "TRANSFER",
        status: "APPROVED",
        title: `Move ${code}`,
        detail: { value, currency: "SAR" },
        warehouseId,
        decidedAt: now,
        decidedByUserId: ctx.userId,
      },
    });
  }
  await p("APPROVED", "100.00", now);
  await p("APPROVED", "25.50", now);
  // Not counted: rejected, still open.
  await p("REJECTED", "999.00", now);
  await p("OPEN", "500.00", null);
});

describe("agent value", () => {
  it("adds up this month's approved credit requests, per agent and in total", async () => {
    const r = await agentValue(ctx, 3);
    expect(r.months).toHaveLength(3);
    const thisMonth = r.months.at(-1)!;
    const line = {
      metric: "CREDITS_REQUESTED",
      count: 2,
      amounts: [{ currency: "SAR", amount: "125.50" }],
    };
    expect(thisMonth.total).toContainEqual(line);
    expect(thisMonth.byAgent).toContainEqual({ agent: "INVOICE_MATCHING", lines: [line] });
    expect(r.months[0]!.total).toEqual([]);
  });

  it("splits each month by branch; organization-wide ones on their own", async () => {
    const thisMonth = (await agentValue(ctx, 1)).months[0]!;
    expect(
      thisMonth.byBranch.map((b) => [b.branch, b.lines.map((l) => [l.metric, l.amounts])]),
    ).toEqual([
      ["JED", [["STOCK_SAVED", [{ currency: "SAR", amount: "80.00" }]]]],
      ["RUH", [["STOCK_SAVED", [{ currency: "SAR", amount: "20.00" }]]]],
      [null, [["CREDITS_REQUESTED", [{ currency: "SAR", amount: "125.50" }]]]],
    ]);
  });

  it("shows a branch manager only their branch's figures", async () => {
    const manager = (
      await addMember(
        ctx,
        "branch_manager",
        { scopeType: "BRANCH", branchId: branches.JED },
        "value-jed",
      )
    ).ctx;
    const m = (await agentValue(manager, 1)).months[0]!;
    expect(m.byBranch.map((b) => b.branch)).toEqual(["JED"]);
    expect(m.total).toEqual([
      { metric: "STOCK_SAVED", count: 1, amounts: [{ currency: "SAR", amount: "80.00" }] },
    ]);
  });

  it("shows only the agents a person may see", async () => {
    // A kitchen member sees no agents at all.
    const cook = (await addMember(ctx, "kitchen", {}, "value-cook")).ctx;
    await expectAppError(agentValue(cook), "FORBIDDEN");
    // An analyst sees some agents (waste & expiry), not invoice matching.
    const analyst = (await addMember(ctx, "analyst", {}, "value-analyst")).ctx;
    const metrics = (await agentValue(analyst, 1)).months[0]!.total.map((l) => l.metric);
    expect(metrics).toEqual(["STOCK_SAVED"]);
  });
});
