import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listAttachments } from "@/modules/attachments/service";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { captureInvoice, getInvoiceCapture } from "./capture";
import { getInvoice } from "./service";

/** Supplier invoices read from a photo into a draft (ADR-273). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let supplierId: string;
let units: Record<string, string>;
let warehouseId: string;

const calls: MessageCreateParamsNonStreaming[] = [];
let replies: Array<Partial<BetaMessage> | Error> = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const next = replies.shift();
    if (!next) throw new Error("no reply scripted");
    if (next instanceof Error) throw next;
    return {
      id: `msg_${calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 1500, output_tokens: 300 },
      content: [],
      ...next,
    } as BetaMessage;
  },
};
const json = (value: unknown): Partial<BetaMessage> => ({
  content: [
    { type: "text", text: JSON.stringify(value), citations: null },
  ] as BetaMessage["content"],
});

/** A PNG by its signature: enough for the type check. */
const PHOTO = {
  name: "invoice.png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
};

const read = (over: Record<string, unknown> = {}) => ({
  supplierName: "Mill Co",
  supplierTaxId: "300000000000003",
  invoiceNumber: "MC-77",
  invoiceDate: "2026-12-10",
  dueDate: null,
  currency: null,
  totalNet: "530",
  totalTax: null,
  totalGross: "530",
  lines: [
    {
      kind: "GOODS",
      description: "Flour",
      supplierCode: null,
      quantity: "40",
      unit: "kg",
      unitPrice: "10",
      netAmount: "400",
      taxRate: null,
    },
    {
      kind: "GOODS",
      description: "Sugar",
      supplierCode: null,
      quantity: "10",
      unit: "kg",
      unitPrice: "12",
      netAmount: "120",
      taxRate: null,
    },
    {
      kind: "CHARGE",
      description: "Delivery fee",
      supplierCode: null,
      quantity: null,
      unit: null,
      unitPrice: null,
      netAmount: "10",
      taxRate: null,
    },
  ],
  ...over,
});

beforeAll(async () => {
  ({ ctx } = await createTenant("invoice-capture"));
  setTestAssistantClient(fake);
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  warehouseId = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" }))
    .id;
  const flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  supplierId = (
    await createSupplier(ctx, { code: "MILL", name: "Mill Co", taxId: "300000000000003" })
  ).id;
  await createSupplier(ctx, { code: "FARM", name: "Green Farm" });
  // 50 kg of flour received at 10.
  const { id } = await createOrder(ctx, { supplierId, warehouseId });
  await addOrderLine(ctx, id, {
    productId: flour,
    quantity: "50",
    unitPrice: "10",
    uomId: units.kg,
  });
  await submitOrder(ctx, id);
  const order = await getOrder(ctx, id);
  await postReceipt(ctx, id, {
    lines: order.lines.map((l) => ({
      purchaseOrderLineId: l.id,
      receivedQuantity: l.quantity.toString(),
      unitPrice: "10",
    })),
  });
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("reading a supplier invoice from a photo (ADR-273)", () => {
  it("needs the assistant switched on, and sends nothing out before", async () => {
    await expectAppError(captureInvoice(ctx, {}, PHOTO), "BUSINESS_RULE_VIOLATION");
    expect(calls).toHaveLength(0);
  });

  it("refuses a file that is not a photo or a PDF", async () => {
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
    await expectAppError(
      captureInvoice(ctx, {}, { name: "x.png", bytes: new TextEncoder().encode("hello") }),
      "BUSINESS_RULE_VIOLATION",
    );
    expect(calls).toHaveLength(0);
  });

  it("makes a draft with the supplier recognised, the photo kept and matched lines added", async () => {
    replies = [json(read())];
    const r = await captureInvoice(ctx, {}, PHOTO);
    expect(r).toMatchObject({ linesRead: 3, linesAdded: 1 });
    // The image went to Claude with the structured reply format.
    const sent = calls.at(-1)!;
    expect(JSON.stringify(sent.messages)).toContain('"media_type":"image/png"');
    expect(sent.output_config?.format).toMatchObject({ type: "json_schema" });

    const inv = await getInvoice(ctx, r.id);
    expect(inv.status).toBe("DRAFT");
    expect(inv.supplier.id).toBe(supplierId);
    expect(inv.supplierInvoiceNo).toBe("MC-77");
    expect(inv.printedGross.toFixed()).toBe("530");
    expect(inv.lines).toHaveLength(1);
    expect(inv.lines[0]).toMatchObject({ kind: "GOODS" });
    expect(inv.lines[0].quantity.toFixed()).toBe("40");
    expect(inv.lines[0].unitPrice.toFixed()).toBe("10");

    const capture = (await getInvoiceCapture(ctx, r.id))!;
    expect(capture.lines.map((l) => [l.status, l.reason, l.invoiceLineNos])).toEqual([
      ["ADDED", null, [1]],
      ["NOT_MATCHED", "NO_PRODUCT", []],
      ["CHARGE", null, []],
    ]);
    const files = await listAttachments(ctx, "SUPPLIER_INVOICE", r.id);
    expect(files.items.map((f) => f.id)).toEqual([capture.attachmentId]);
    // Tokens are metered.
    const usage = await getDb().usageDaily.findMany({
      where: { organizationId: ctx.organizationId, metric: "ai.input_tokens" },
    });
    expect(usage.reduce((n, u) => n + Number(u.quantity), 0)).toBeGreaterThanOrEqual(1500);
  });

  it("refuses the same supplier invoice number twice", async () => {
    replies = [json(read())];
    await expectAppError(captureInvoice(ctx, {}, PHOTO), "CONFLICT");
  });

  it("asks for the supplier when it is not recognised, and uses the one chosen", async () => {
    replies = [
      json(read({ supplierName: "Unknown Trading", supplierTaxId: null, invoiceNumber: "U-1" })),
    ];
    await expectAppError(captureInvoice(ctx, {}, PHOTO), "BUSINESS_RULE_VIOLATION");
    replies = [
      json(read({ supplierName: "Unknown Trading", supplierTaxId: null, invoiceNumber: "U-1" })),
    ];
    const r = await captureInvoice(ctx, { supplierId }, PHOTO);
    // Only 10 kg of flour is left to invoice: the extra 30 kg shows as a quantity variance.
    const inv = await getInvoice(ctx, r.id);
    expect(inv.lines[0].quantity.toFixed()).toBe("40");
    expect(inv.matchStatus).toBe("EXCEPTION");
  });

  it("refuses a document it could not read, with no draft made", async () => {
    const before = await getDb().supplierInvoice.count({
      where: { organizationId: ctx.organizationId },
    });
    replies = [
      { content: [{ type: "text", text: "sorry", citations: null }] as BetaMessage["content"] },
    ];
    await expectAppError(captureInvoice(ctx, {}, PHOTO), "BUSINESS_RULE_VIOLATION");
    replies = [json(read({ invoiceNumber: null }))];
    await expectAppError(captureInvoice(ctx, {}, PHOTO), "BUSINESS_RULE_VIOLATION");
    expect(
      await getDb().supplierInvoice.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(before);
  });

  it("is for people who enter invoices", async () => {
    const viewer = (await addMember(ctx, "kitchen")).ctx;
    await expectAppError(captureInvoice(viewer, {}, PHOTO), "FORBIDDEN");
  });
});
