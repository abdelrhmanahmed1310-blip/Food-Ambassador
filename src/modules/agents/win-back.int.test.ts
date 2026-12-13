import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { businessDate } from "@/modules/inventory/rules";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createCustomer } from "@/modules/pos/customers";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { readSettings } from "./rules";
import { decideProposal, updateAgent } from "./service";
import { runWinBack } from "./win-back";

/** The customer win-back agent (ADR-182). */

let ctx: TenantContext;
// As if 60 days from now: today's orders are then 60 days old.
const later = new Date(Date.now() + 60 * 86_400_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("win-back"));
  const today = businessDate(ctx.timeZone);
  const each = (await listUnits(ctx)).find((u) => u.code === "each")!.id;
  const branchId = (await createBranch(ctx, { code: "OLY", name: "Olaya", type: "RESTAURANT" })).id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const productId = (
    await createProduct(ctx, {
      sku: "WRAP",
      nameEn: "Wrap",
      type: "FINISHED_GOOD",
      baseUomId: each,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId,
    productId,
    quantity: "100",
    uomId: each,
    unitCost: "8",
  });
  const category = (await createMenuCategory(ctx, { name: "Menu" })).id;
  const item = (
    await createMenuItem(ctx, {
      code: "WRAP",
      name: "Wrap",
      categoryId: category,
      kind: "ITEM",
      productId,
    })
  ).id;
  await addMenuItemPrice(ctx, item, { channel: "TAKEAWAY", price: "25", effectiveFrom: today });
  const register = (await createRegister(ctx, { branchId, warehouseId, code: "T1", name: "Till" }))
    .id;
  const shiftId = (await openShift(ctx, register, { openingFloat: "0" })).id;
  const sell = (customerId: string) =>
    submitOrder(ctx, {
      orderId: randomUUID(),
      registerId: register,
      shiftId,
      channel: "TAKEAWAY",
      lines: [{ itemId: item, quantity: "1" }],
      payments: [{ method: "CARD", amount: "25" }],
      customerId,
    });
  // Two regulars (three orders each), one of whom agreed to offers; a one-off guest.
  for (const [name, phone, consent, times] of [
    ["Sara", "+966501110001", true, 3],
    ["Omar", "+966501110002", false, 3],
    ["Once", "+966501110003", true, 1],
  ] as const) {
    const id = (await createCustomer(ctx, { name, phone, marketingConsent: consent ? "on" : "" }))
      .id;
    for (let i = 0; i < times; i++) await sell(id);
  }
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("customer win-back agent (ADR-182)", () => {
  it("finds lapsed regulars, and proposes nothing without a message", async () => {
    // Today they are not lapsed.
    const now = await runWinBack(ctx, readSettings("WIN_BACK", {}), () => undefined);
    expect(now.findings).toEqual([]);
    const r = await runWinBack(ctx, readSettings("WIN_BACK", {}), () => undefined, later);
    expect(r.findings.map((f) => f.code)).toEqual(["LAPSED_REGULARS", "WIN_BACK_MESSAGE_MISSING"]);
    expect(r.findings[0].params).toMatchObject({ count: 2, reachable: 1, spend: "150.00" });
    expect(r.proposals).toEqual([]);
  });

  it("proposes a campaign with the message set, approved into a segment and a draft campaign", async () => {
    const settings = readSettings("WIN_BACK", { message: "Hello {name}, we kept your table." });
    const r = await runWinBack(ctx, settings, () => undefined, later);
    const [proposal] = r.proposals;
    expect(proposal).toMatchObject({ kind: "WIN_BACK_CAMPAIGN" });
    expect(proposal.detail).toMatchObject({
      count: 2,
      reachable: 1,
      channel: "SMS",
      message: "Hello {name}, we kept your table.",
    });

    await updateAgent(ctx, "WIN_BACK", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    const db = getDb();
    const agent = await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "WIN_BACK" },
    });
    const run = await db.agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        trigger: "MANUAL",
        status: "SUCCEEDED",
        finishedAt: new Date(),
      },
    });
    const p = await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "WIN_BACK_CAMPAIGN",
        title: proposal.title,
        detail: proposal.detail as object,
      },
    });
    // While one is open, no other is proposed.
    expect((await runWinBack(ctx, settings, () => undefined, later)).proposals).toEqual([]);
    const cook = (await addMember(ctx, "kitchen", {}, "win-back-cook")).ctx;
    await expectAppError(decideProposal(cook, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const done = (await db.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).detail as {
      segmentId: string;
      campaignId: string;
    };
    const campaign = await db.campaign.findUniqueOrThrow({ where: { id: done.campaignId } });
    expect([campaign.status, campaign.channel, campaign.body, campaign.segmentId]).toEqual([
      "DRAFT",
      "SMS",
      "Hello {name}, we kept your table.",
      done.segmentId,
    ]);
    const segment = await db.customerSegment.findUniqueOrThrow({ where: { id: done.segmentId } });
    expect(segment.rules).toMatchObject({
      minOrders: 3,
      notVisitedForDays: 45,
      visitedWithinDays: 180,
      consentOnly: true,
    });
  });
});
