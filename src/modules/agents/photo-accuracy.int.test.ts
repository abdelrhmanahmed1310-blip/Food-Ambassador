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
import { getInvoice, postInvoice, updateInvoiceHeader } from "@/modules/invoices/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { photoAccuracy } from "./photo-accuracy";

/** How documents read from photos held up (ADR-289). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
const PHOTO = {
  name: "invoice.png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
};
let ctx: TenantContext;
const reply = JSON.stringify({
  supplierName: "Mill Co",
  supplierTaxId: null,
  invoiceNumber: "M-1",
  invoiceDate: "2026-12-10",
  dueDate: null,
  currency: null,
  totalNet: null,
  totalTax: null,
  totalGross: "100",
  lines: [
    {
      kind: "GOODS",
      description: "Flour",
      supplierCode: null,
      quantity: "10",
      unit: "kg",
      unitPrice: "10",
      netAmount: "100",
      taxRate: null,
    },
    {
      kind: "GOODS",
      description: "Saffron",
      supplierCode: null,
      quantity: "1",
      unit: "g",
      unitPrice: "50",
      netAmount: "50",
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
  ({ ctx } = await createTenant("photo-accuracy"));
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
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
});

afterAll(() => setTestAssistantClient(null));

describe("photo accuracy (ADR-289)", () => {
  it("compares what was read with the invoice as posted, by month and supplier", async () => {
    const r = await captureInvoice(ctx, {}, PHOTO);
    // Nothing is judged while the invoice is a draft.
    let report = await photoAccuracy(ctx);
    expect(report.months.at(-1)!.invoices).toMatchObject({ read: 1, waiting: 1, invoices: 0 });
    // The person corrects the number as printed, and posts it.
    const inv = await getInvoice(ctx, r.id);
    await updateInvoiceHeader(ctx, r.id, {
      supplierInvoiceNo: "M-1A",
      invoiceDate: "2026-12-10",
      dueDate: "",
      printedGross: inv.grossAmount.toFixed(),
    });
    await postInvoice(ctx, r.id);
    report = await photoAccuracy(ctx);
    expect(report.months.at(-1)!.invoices).toMatchObject({
      read: 1,
      waiting: 0,
      invoices: 1,
      kept: 1,
      notFilled: 1,
      headersCorrected: 1,
      keptPercent: 100,
      tokens: 600,
    });
    expect(report.suppliers).toEqual([
      expect.objectContaining({ supplier: "MILL", keptPercent: 100 }),
    ]);
  });

  it("counts count sheets read from a photo, and is for settings managers", async () => {
    await getDb().auditEvent.create({
      data: {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: "stock_count.read_from_photo",
        entityType: "stock_count",
        changes: { read: 12, counted: 9, added: 1, notMatched: 2 },
      },
    });
    const report = await photoAccuracy(ctx);
    expect(report.months.at(-1)!.counts).toEqual({ sheets: 1, read: 12, filled: 10, left: 2 });
    const analyst = (await addMember(ctx, "analyst", {}, "photo-analyst")).ctx;
    await expectAppError(photoAccuracy(analyst), "FORBIDDEN");
  });
});
