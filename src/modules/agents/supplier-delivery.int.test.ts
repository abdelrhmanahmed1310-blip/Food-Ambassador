import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import {
  addOrderLine,
  closeOrder,
  createOrder,
  getOrder,
  submitOrder,
} from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { getDb } from "@/server/db/client";
import { readSettings } from "./rules";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";
import { runSupplierDelivery } from "./supplier-delivery";

/** The supplier delivery agent (ADR-286). */

let ctx: TenantContext;
let warehouseId: string;
let flour: string;
let kg: string;
const day = (n: number) => addDays(businessDate(ctx.timeZone), n);
const run = (c: TenantContext = ctx, settings: Record<string, unknown> = {}) =>
  runSupplierDelivery(c, readSettings("SUPPLIER_DELIVERY", settings), () => {});

async function order(
  supplierId: string,
  expectedOn: string,
  receive?: { quantity: string; rejected?: string },
) {
  const { id } = await createOrder(ctx, { supplierId, warehouseId, expectedOn });
  await addOrderLine(ctx, id, { productId: flour, quantity: "10", unitPrice: "5", uomId: kg });
  await submitOrder(ctx, id);
  if (receive) {
    const o = await getOrder(ctx, id);
    await postReceipt(ctx, id, {
      lines: o.lines.map((l) => ({
        purchaseOrderLineId: l.id,
        receivedQuantity: receive.quantity,
        rejectedQuantity: receive.rejected ?? "0",
        rejectionReason: receive.rejected ? "DAMAGED" : undefined,
        unitPrice: "5",
      })),
    });
  }
  return id;
}

beforeAll(async () => {
  ({ ctx } = await createTenant("supplier-delivery"));
  kg = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id])).kg!;
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  warehouseId = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" }))
    .id;
  flour = (
    await createProduct(ctx, { sku: "FLOUR", nameEn: "Flour", type: "RAW_MATERIAL", baseUomId: kg })
  ).id;

  // MILL: three deliveries, two late, one short and closed, one with rejects.
  const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  await order(mill, day(-3), { quantity: "10", rejected: "2" });
  const short = await order(mill, day(-1), { quantity: "5" });
  await closeOrder(ctx, short, { reason: "Rest not available" });
  await order(mill, day(2), { quantity: "10" });
  // GOOD: three on time and complete.
  const good = (await createSupplier(ctx, { code: "GOOD", name: "Good Foods" })).id;
  for (const n of [1, 2, 3]) await order(good, day(n), { quantity: "10" });
  // SLOW: one approved order five days past its date, nothing received.
  const slow = (await createSupplier(ctx, { code: "SLOW", name: "Slow Trading" })).id;
  await order(slow, day(-5));
});

describe("supplier delivery agent (ADR-286)", () => {
  it("reports late, short, rejected and overdue deliveries with one follow-up per supplier", async () => {
    const r = await run();
    expect(r.summary).toMatchObject({ suppliers: 3, receipts: 6, flagged: 2 });
    const of = (supplier: string) =>
      r.findings
        .filter((f) => f.params.supplier === supplier && f.code !== "DELIVERY_LEAD_TIME")
        .map((f) => f.code);
    // The order with rejects is only partly received, so it is still overdue too.
    expect(of("MILL")).toEqual([
      "DELIVERY_LATE",
      "DELIVERY_SHORT",
      "DELIVERY_REJECTED",
      "DELIVERY_OVERDUE",
    ]);
    expect(of("SLOW")).toEqual(["DELIVERY_OVERDUE"]);
    expect(of("GOOD")).toEqual([]);
    expect(r.findings.find((f) => f.code === "DELIVERY_LATE")?.params).toMatchObject({
      percent: "33",
      receipts: 3,
      days: 2,
    });
    const followUps = r.proposals.filter((p) => p.kind === "FOLLOW_UP");
    expect(followUps.map((p) => p.entityType)).toEqual(["supplier_delivery", "supplier_delivery"]);
    const mill = followUps.find((p) => p.title.startsWith("MILL"))!;
    expect(mill.detail).toMatchObject({
      agentKind: "SUPPLIER_DELIVERY",
      onTimePercent: "33",
      // The short order (5 of 10) and a complete one (10 of 10).
      fillPercent: "75",
      avgDaysLate: 2,
      nextStep: { kind: "MESSAGE" },
    });
    expect((mill.detail.nextStep as { body: { en: string } }).body.en).toContain(
      "order 2 day(s) earlier",
    );
  });

  it("follows its limits and needs supplier and purchasing access", async () => {
    const lenient = await run(ctx, {
      onTimePercent: "30",
      fillPercent: "75",
      rejectPercent: "10",
      overdueDays: "7",
      leadTimeGapDays: "0",
    });
    expect(lenient.findings).toEqual([]);
    expect(lenient.proposals).toEqual([]);
    const { ctx: cashier } = await addMember(ctx, "cashier");
    await expect(run(cashier)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("proposes the supplier's lead time from what its deliveries took (ADR-291)", async () => {
    // Delivered the day they were approved: 0 days, and no lead time recorded.
    const r = await run();
    const lead = r.proposals.filter((p) => p.kind === "LEAD_TIME");
    expect(lead.map((p) => [p.detail.supplier, p.detail.from, p.detail.to])).toEqual([
      ["GOOD", null, 0],
      ["MILL", null, 0],
    ]);
    expect(r.findings.find((f) => f.code === "DELIVERY_LEAD_TIME")?.params).toMatchObject({
      supplier: "GOOD",
      days: 0,
      current: "none",
      receipts: 3,
    });
    // Approved, it sets the lead time; then there is nothing more to propose for it.
    await updateAgent(ctx, "SUPPLIER_DELIVERY", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "7",
    });
    await runAgentNow(ctx, "SUPPLIER_DELIVERY");
    const [p] = (await listProposals(ctx, { status: "OPEN", mine: false })).items.filter(
      (x) => x.kind === "LEAD_TIME" && x.title.startsWith("GOOD"),
    );
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const good = await getDb().supplier.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, code: "GOOD" },
    });
    expect(good.leadTimeDays).toBe(0);
    expect(
      (await run()).proposals.filter((x) => x.kind === "LEAD_TIME").map((x) => x.detail.supplier),
    ).toEqual(["MILL"]);
  });
});
