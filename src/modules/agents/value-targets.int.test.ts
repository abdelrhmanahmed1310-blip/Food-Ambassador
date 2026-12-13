import { beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { updateAgent } from "./service";
import { setValueTargets, valueTargetProgress, valueTargets } from "./value-targets";

/** Monthly targets for what the agents recover or save (ADR-261). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("value-targets", { timeZone: "UTC" }));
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
    },
  });
  for (const [total, currency] of [
    ["300.00", ctx.baseCurrency],
    ["50.00", ctx.baseCurrency],
    ["999.00", ctx.baseCurrency === "USD" ? "EUR" : "USD"],
  ] as const)
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "CREDIT_REQUEST",
        status: "APPROVED",
        title: `Credit ${total}`,
        detail: { total, currency },
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
      },
    });
});

describe("value targets (ADR-261)", () => {
  it("are set and cleared by settings managers, in the base currency, audited", async () => {
    expect((await valueTargets(ctx)).map((t) => [t.agent, t.monthlyAmount])).toEqual([
      ["INVOICE_MATCHING", null],
      ["DELIVERY_PAYOUTS", null],
      ["WASTE_EXPIRY", null],
    ]);
    await setValueTargets(ctx, { INVOICE_MATCHING: "500", WASTE_EXPIRY: "200.5" });
    expect((await valueTargets(ctx)).map((t) => [t.agent, t.monthlyAmount, t.currency])).toEqual([
      ["INVOICE_MATCHING", "500.00", ctx.baseCurrency],
      ["DELIVERY_PAYOUTS", null, null],
      ["WASTE_EXPIRY", "200.50", ctx.baseCurrency],
    ]);
    // Left out keeps it; empty clears it.
    await setValueTargets(ctx, { WASTE_EXPIRY: "" });
    expect((await valueTargets(ctx)).map((t) => t.monthlyAmount)).toEqual(["500.00", null, null]);
    const audit = await getDb().auditEvent.findMany({
      where: { organizationId: ctx.organizationId, action: "agent.value_targets_set" },
    });
    expect(audit).toHaveLength(2);
  });

  it("refuses bad amounts, other agents and other people", async () => {
    for (const bad of [
      { INVOICE_MATCHING: "0" },
      { INVOICE_MATCHING: "-5" },
      { INVOICE_MATCHING: "1.234" },
      { MENU_MARGIN: "10" },
    ])
      await expectAppError(setValueTargets(ctx, bad), "VALIDATION_FAILED");
    const analyst = (await addMember(ctx, "analyst", {}, "targets-analyst")).ctx;
    await expectAppError(setValueTargets(analyst, { INVOICE_MATCHING: "1" }), "FORBIDDEN");
  });

  it("measures this month against the target, in its currency only", async () => {
    expect(await valueTargetProgress(ctx)).toEqual([
      {
        agent: "INVOICE_MATCHING",
        metric: "CREDITS_REQUESTED",
        month: expect.stringMatching(/^\d{4}-\d{2}$/),
        target: "500.00",
        currency: ctx.baseCurrency,
        achieved: "350.00",
        percent: 70,
        met: false,
      },
    ]);
  });

  it("is not shown to a person who works in some branches", async () => {
    const branchId = (await createBranch(ctx, { code: "TGT", name: "T", type: "RESTAURANT" })).id;
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId }, "targets-bm")
    ).ctx;
    expect(await valueTargetProgress(manager)).toEqual([]);
  });
});
