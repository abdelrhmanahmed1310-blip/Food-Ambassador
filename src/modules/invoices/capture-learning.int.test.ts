import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { captureInvoice, getInvoiceCapture } from "./capture";
import { addGoodsLine, getInvoice, postInvoice, updateInvoiceHeader } from "./service";

/** Learning from corrected invoices read from a photo (ADR-292). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
const PHOTO = {
  name: "invoice.png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
};
let ctx: TenantContext;
let supplierId: string;
let saffron: string;
let reply = "";
const read = (number: string) =>
  JSON.stringify({
    supplierName: "Spice House",
    supplierTaxId: null,
    invoiceNumber: number,
    invoiceDate: "2026-12-10",
    dueDate: null,
    currency: null,
    totalNet: null,
    totalTax: null,
    totalGross: null,
    lines: [
      {
        kind: "GOODS",
        // How this supplier writes it: nothing like the product's name.
        description: "Premium red threads",
        supplierCode: null,
        quantity: "2",
        unit: "g",
        unitPrice: "50",
        netAmount: "100",
        taxRate: null,
      },
    ],
  });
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

beforeAll(async () => {
  ({ ctx } = await createTenant("capture-learning"));
  setTestAssistantClient(fake);
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
  ).id;
  saffron = (
    await createProduct(ctx, {
      sku: "SAFFRON",
      nameEn: "Saffron",
      type: "RAW_MATERIAL",
      baseUomId: units.g,
    })
  ).id;
  supplierId = (await createSupplier(ctx, { code: "SPICE", name: "Spice House" })).id;
  await saveSupplierProduct(ctx, supplierId, { productId: saffron, purchaseUomId: units.g });
  const { id } = await createOrder(ctx, { supplierId, warehouseId });
  await addOrderLine(ctx, id, {
    productId: saffron,
    quantity: "4",
    unitPrice: "50",
    uomId: units.g,
  });
  await submitOrder(ctx, id);
  const order = await getOrder(ctx, id);
  await postReceipt(ctx, id, {
    lines: order.lines.map((l) => ({
      purchaseOrderLineId: l.id,
      receivedQuantity: "4",
      unitPrice: "50",
    })),
  });
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
});

afterAll(() => setTestAssistantClient(null));

describe("learning from corrections (ADR-292)", () => {
  it("remembers how the supplier wrote a line the person filled in by hand", async () => {
    reply = read("S-1");
    const r = await captureInvoice(ctx, {}, PHOTO);
    expect((await getInvoiceCapture(ctx, r.id))!.lines[0]).toMatchObject({
      status: "NOT_MATCHED",
      reason: "NO_PRODUCT",
    });
    // The person adds the saffron by hand and posts.
    const receiptLine = await getDb().goodsReceiptLine.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, productId: saffron },
    });
    await addGoodsLine(ctx, r.id, {
      receiptLineId: receiptLine.id,
      quantity: "2",
      unitPrice: "50",
    });
    const inv = await getInvoice(ctx, r.id);
    await updateInvoiceHeader(ctx, r.id, {
      supplierInvoiceNo: "S-1",
      invoiceDate: "2026-12-10",
      dueDate: "",
      printedGross: inv.grossAmount.toFixed(),
    });
    await postInvoice(ctx, r.id);
    const item = await getDb().supplierProduct.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, supplierId, productId: saffron },
    });
    expect(item.readNames).toEqual(["Premium red threads"]);
  });

  it("matches it by itself on the supplier's next invoice", async () => {
    reply = read("S-2");
    const r = await captureInvoice(ctx, {}, PHOTO);
    expect(r).toMatchObject({ linesRead: 1, linesAdded: 1 });
    expect((await getInvoiceCapture(ctx, r.id))!.lines[0]).toMatchObject({ status: "ADDED" });
  });
});
