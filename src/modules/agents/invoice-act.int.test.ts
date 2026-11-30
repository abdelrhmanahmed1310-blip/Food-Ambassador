import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { businessDate } from "@/modules/inventory/rules";
import { addGoodsLine, createInvoice, getInvoice } from "@/modules/invoices/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { getReceipt, postReceipt } from "@/modules/procurement/receipts";
import { updateProcurementSettings } from "@/modules/procurement/settings";
import { createSupplier } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import { applyCountryPreset, getTaxSetup, updateTaxSettings } from "@/modules/tax/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { listProposals, runAgentNow, updateAgent } from "./service";

/** The invoice matching agent acting within limits (ADR-187). */

let ctx: TenantContext;
let finance: TenantContext;
let units: Record<string, string>;
let warehouseId: string;
let supplierId: string;
let flour: string;

/** Ordered and received 50 kg at 10, billed by `who` at `price`: (price − 10) × 50 over, before VAT. */
async function overbilled(who: TenantContext, ref: string, price: number) {
  const { id: orderId } = await createOrder(ctx, { supplierId, warehouseId });
  await addOrderLine(ctx, orderId, {
    productId: flour,
    quantity: "50",
    unitPrice: "10",
    uomId: units.kg,
  });
  await submitOrder(ctx, orderId);
  const order = await getOrder(ctx, orderId);
  const receipt = await postReceipt(ctx, orderId, {
    lines: [{ purchaseOrderLineId: order.lines[0].id, receivedQuantity: "50", unitPrice: "10" }],
  });
  const receiptLine = (await getReceipt(ctx, receipt.id)).lines[0].id;
  const inv = await createInvoice(who, {
    supplierId,
    supplierInvoiceNo: ref,
    invoiceDate: businessDate(ctx.timeZone),
    printedGross: (50 * price * 1.15).toFixed(2),
  });
  await addGoodsLine(who, inv.id, {
    receiptLineId: receiptLine,
    quantity: "50",
    unitPrice: String(price),
  });
  return inv;
}

beforeAll(async () => {
  ({ ctx } = await createTenant("invoice-act"));
  finance = (await addMember(ctx, "finance", {}, "invoice-act-finance")).ctx;
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  warehouseId = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" }))
    .id;
  flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  supplierId = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  await applyCountryPreset(ctx, "SA");
  const codes = Object.fromEntries((await getTaxSetup(ctx)).codes.map((c) => [c.code, c.id]));
  await updateTaxSettings(ctx, {
    country: "SA",
    vatRegistered: "on",
    pricesIncludeTax: "",
    defaultSalesTaxCodeId: codes.STD,
    defaultPurchaseTaxCodeId: codes.STD,
    vatNumber: "310122393500003",
  });
  await updateProcurementSettings(ctx, {
    overReceiptTolerancePercent: "0",
    invoicePriceTolerancePercent: "2",
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("invoice matching acting within limits (ADR-187)", () => {
  it("accepts small differences itself, never above the amount or what its person entered", async () => {
    const small = await overbilled(finance, "MC-1", 12); // 100 over
    const large = await overbilled(finance, "MC-2", 18); // 400 over
    const own = await overbilled(ctx, "MC-3", 11); // 50 over, entered by the agent's person
    await updateAgent(ctx, "INVOICE_MATCHING", {
      enabled: true,
      autonomy: "ACT",
      runHour: "6",
      settings: { maxCreditAmount: "150", maxActionsPerRun: "3", holdHours: "0" },
    });
    expect((await runAgentNow(ctx, "INVOICE_MATCHING")).error).toBeUndefined();

    const all = [
      ...(await listProposals(ctx, { status: "APPROVED" })).items,
      ...(await listProposals(ctx, { status: "OPEN" })).items,
    ]
      .filter((p) => p.kind === "CREDIT_REQUEST")
      .map((p) => ({ ...p, detail: p.detail as Record<string, unknown> }));
    const by = (number: string) => all.find((p) => p.detail.invoiceNumber === number)!;
    expect(by(small.number)).toMatchObject({ status: "APPROVED", actedByAgent: true });
    expect((await getInvoice(ctx, small.id)).exceptionNote).toBe(
      `Credit note of 100.00 ${ctx.baseCurrency} requested from Mill Co for the differences (agent proposal).`,
    );
    // Above the amount: left to people.
    expect(by(large.number).status).toBe("OPEN");
    expect(by(large.number).detail.actionError).toBeUndefined();
    expect((await getInvoice(ctx, large.id)).exceptionApprovedAt).toBeNull();
    // Entered by the agent's person: the usual rule applies, so it goes back with the reason.
    expect(by(own.number).status).toBe("OPEN");
    expect(String(by(own.number).detail.actionError)).not.toBe("");
    expect((await getInvoice(ctx, own.id)).exceptionApprovedAt).toBeNull();
  });
});
