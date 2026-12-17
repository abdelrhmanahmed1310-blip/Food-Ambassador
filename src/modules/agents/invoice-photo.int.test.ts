import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { captureInvoice } from "@/modules/invoices/capture";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { runInvoiceMatching } from "./invoice-matching";
import { readSettings } from "./rules";

/** The invoice matching agent's follow-up of invoices read from a photo (ADR-284). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let invoiceId: string;
let reply = "";
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 100 },
      content: [{ type: "text", text: reply, citations: null }],
    } as BetaMessage;
  },
};
const run = (settings: Record<string, unknown> = {}) =>
  runInvoiceMatching(ctx, readSettings("INVOICE_MATCHING", settings), () => {});
const codes = (r: Awaited<ReturnType<typeof run>>) =>
  r.findings.map((f) => f.code).filter((c) => c.startsWith("PHOTO_"));

beforeAll(async () => {
  ({ ctx } = await createTenant("invoice-photo-agent"));
  setTestAssistantClient(fake);
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
  ).id;
  const flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  const supplierId = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  const { id } = await createOrder(ctx, { supplierId, warehouseId });
  await addOrderLine(ctx, id, {
    productId: flour,
    quantity: "10",
    unitPrice: "10",
    uomId: units.kg,
  });
  await submitOrder(ctx, id);
  const order = await getOrder(ctx, id);
  await postReceipt(ctx, id, {
    lines: order.lines.map((l) => ({
      purchaseOrderLineId: l.id,
      receivedQuantity: "10",
      unitPrice: "10",
    })),
  });
  // The price list says 10; the photo was read as 100 (a misread decimal point).
  await saveSupplierProduct(ctx, supplierId, {
    productId: flour,
    purchaseUomId: units.kg,
    lastUnitPrice: "10",
  });
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
  reply = JSON.stringify({
    supplierName: "Mill Co",
    supplierTaxId: null,
    invoiceNumber: "M-1",
    invoiceDate: "2026-12-10",
    dueDate: null,
    currency: null,
    totalNet: null,
    totalTax: null,
    totalGross: "1010",
    lines: [
      {
        kind: "GOODS",
        description: "Flour",
        supplierCode: null,
        quantity: "10",
        unit: "kg",
        unitPrice: "100",
        netAmount: "1000",
        taxRate: null,
      },
      {
        kind: "CHARGE",
        description: "Delivery",
        supplierCode: null,
        quantity: null,
        unit: null,
        unitPrice: null,
        netAmount: "10",
        taxRate: null,
      },
    ],
  });
  invoiceId = (
    await captureInvoice(
      ctx,
      {},
      { name: "i.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) },
    )
  ).id;
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("invoices read from a photo (ADR-284)", () => {
  it("reports lines left off the draft and prices off the price list", async () => {
    const r = await run();
    expect(codes(r)).toEqual(["PHOTO_LINES_LEFT", "PHOTO_PRICE_OFF_LIST"]);
    expect(r.findings.find((f) => f.code === "PHOTO_LINES_LEFT")!.params).toMatchObject({
      supplier: "MILL",
      count: 1,
      examples: "Delivery",
    });
    expect(r.findings.find((f) => f.code === "PHOTO_PRICE_OFF_LIST")!.params).toMatchObject({
      examples: "FLOUR",
    });
    expect(r.summary).toMatchObject({ photoDrafts: 1 });
    // Not waiting long enough for a follow-up yet.
    expect(r.proposals.filter((p) => p.kind === "FOLLOW_UP")).toEqual([]);
  });

  it("follows up a draft left waiting, apart from any credit request", async () => {
    await getDb().supplierInvoice.update({
      where: { id: invoiceId },
      data: { createdAt: new Date(Date.now() - 5 * 86_400_000) },
    });
    const r = await run({ priceListTolerancePercent: "0" });
    expect(codes(r)).toEqual(["PHOTO_LINES_LEFT", "PHOTO_DRAFT_WAITING"]);
    const followUp = r.proposals.find((p) => p.kind === "FOLLOW_UP")!;
    expect(followUp).toMatchObject({
      entityType: "supplier_invoice_photo",
      entityId: invoiceId,
      detail: { agentKind: "INVOICE_MATCHING", nextStep: { kind: "CHECK" } },
    });
  });
});
