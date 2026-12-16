import "server-only";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import { screenFile, uploadAttachment } from "@/modules/attachments/service";
import type { AttachmentType } from "@/modules/attachments/rules";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { describeProviderError } from "@/modules/assistant/client";
import { FALLBACK_MODELS } from "@/modules/assistant/rules";
import { connectedAssistant } from "@/modules/assistant/service";
import { businessDate } from "@/modules/inventory/rules";
import { optionalUuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { recordUsage, withinLimit } from "@/modules/usage/service";
import { withTenantTx } from "@/server/db/transactions";
import { AppError, businessRuleViolation, validationFailed } from "@/server/errors";
import {
  CAPTURE_SCHEMA,
  CAPTURE_SYSTEM_PROMPT,
  matchReadLines,
  matchSupplier,
  parseCapture,
  type LineOutcome,
  type ReadHeader,
  type ReadInvoice,
  type ReadLine,
} from "./capture-rules";
import { addGoodsLine, createInvoice, uninvoicedReceiptLines } from "./service";

/**
 * Supplier invoices read from a photo or PDF (DECISIONS.md ADR-273). Claude
 * reads the document with the organization's own connection (ADR-122) and
 * metered tokens (ADR-146); the app then makes a DRAFT invoice from it
 * through the ordinary invoice service — so every rule of the 3-way match
 * (ADR-038) applies — keeps the photo as the invoice's attachment, and adds
 * the lines it can match to received goods. Nothing is posted: the person
 * checks the draft against the photo and posts it as usual.
 */

const inputSchema = z.object({
  /** Empty: recognised from the document. */
  supplierId: optionalUuidSchema,
  companyId: optionalUuidSchema,
});

/** What became of one line read from the document. */
export type CapturedLine = ReadLine & {
  status: "ADDED" | "CHARGE" | "NOT_MATCHED" | "NOT_ADDED";
  /** NOT_MATCHED: why; NOT_ADDED: the rule the invoice service gave. */
  reason: string | null;
  /** The invoice lines made from it (one per receipt line it was spread over). */
  invoiceLineNos: number[];
};

type Assistant = NonNullable<Awaited<ReturnType<typeof connectedAssistant>>>;

/** One call to Claude for the document, with its tokens metered. */
async function readDocument(
  organizationId: string,
  assistant: Assistant,
  file: { bytes: Uint8Array; contentType: AttachmentType },
) {
  const data = Buffer.from(file.bytes).toString("base64");
  const source =
    file.contentType === "application/pdf"
      ? {
          type: "document" as const,
          source: { type: "base64" as const, media_type: "application/pdf" as const, data },
        }
      : {
          type: "image" as const,
          source: { type: "base64" as const, media_type: file.contentType, data },
        };
  const params: MessageCreateParamsNonStreaming = {
    model: assistant.model,
    max_tokens: 16000,
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: CAPTURE_SCHEMA },
    },
    system: [{ type: "text", text: CAPTURE_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [source, { type: "text", text: "Read this supplier invoice." }],
      },
    ],
    // A declined request is re-run on Anthropic's recommended fallback model.
    ...(FALLBACK_MODELS.has(assistant.model)
      ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
      : {}),
  };
  let read: ReadInvoice | null = null;
  let error: string | null = null;
  let model: string = assistant.model;
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    const response = await assistant.client.create(params);
    model = response.model;
    inputTokens = response.usage.input_tokens;
    outputTokens = response.usage.output_tokens;
    if (response.stop_reason === "refusal") error = "The model declined to read this document.";
    else if (response.stop_reason === "max_tokens") error = "The document has too many lines.";
    else {
      const text = response.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
        .join("")
        .trim();
      read = parseCapture(text);
      if (!read) error = "The reply could not be read.";
    }
  } catch (e) {
    error = describeProviderError(e);
  }
  await recordUsage(organizationId, "ai.input_tokens", inputTokens, model);
  await recordUsage(organizationId, "ai.output_tokens", outputTokens, model);
  return { read, error, model, inputTokens, outputTokens };
}

/**
 * Read a supplier invoice from a photo or PDF into a new draft invoice.
 * Returns the draft's id; the read and each line's outcome are kept with it.
 */
export async function captureInvoice(
  ctx: TenantContext,
  rawInput: unknown,
  file: { name: string; bytes: Uint8Array },
) {
  assertPermission(ctx.grants, "invoices.manage");
  const parsed = inputSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const input = parsed.data;
  // The file is checked (size, type, virus scan) before anything is sent out.
  const screened = await screenFile(ctx, file, { entityType: "SUPPLIER_INVOICE" });
  const assistant = await connectedAssistant(ctx.organizationId);
  if (!assistant)
    throw businessRuleViolation("ASSISTANT_NOT_CONNECTED", "The assistant is not switched on");
  if (!(await withinLimit(ctx.organizationId, "aiTokensPerMonth")))
    throw businessRuleViolation("USAGE_LIMIT_REACHED", "The monthly AI limit is reached");

  const suppliers = await withTenantTx(ctx.organizationId, (tx) =>
    tx.supplier.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, name: true, nameAr: true, taxId: true },
    }),
  );
  if (input.supplierId && !suppliers.some((s) => s.id === input.supplierId))
    throw businessRuleViolation("INVOICE_PHOTO_SUPPLIER_UNKNOWN", "Choose the supplier", {
      field: "supplierId",
      name: "—",
    });

  const result = await readDocument(ctx.organizationId, assistant, {
    bytes: file.bytes,
    contentType: screened.contentType,
  });
  if (!result.read)
    throw businessRuleViolation("INVOICE_PHOTO_UNREADABLE", result.error ?? "Unreadable", {
      field: "file",
    });
  const { header, lines } = result.read;
  const supplierId = input.supplierId ?? matchSupplier(header, suppliers);
  if (!supplierId)
    throw businessRuleViolation(
      "INVOICE_PHOTO_SUPPLIER_UNKNOWN",
      "The supplier on the document was not recognised",
      { field: "supplierId", name: header.supplierName ?? "—" },
    );
  if (!header.invoiceNumber)
    throw businessRuleViolation(
      "INVOICE_PHOTO_NO_NUMBER",
      "No invoice number could be read from the document",
      { field: "file" },
    );

  const invoiceDate = header.invoiceDate ?? businessDate(ctx.timeZone);
  const inv = await createInvoice(ctx, {
    supplierId,
    supplierInvoiceNo: header.invoiceNumber,
    invoiceDate,
    dueDate: header.dueDate && header.dueDate >= invoiceDate ? header.dueDate : "",
    printedGross: header.totalGross ?? "0",
    companyId: input.companyId ?? "",
  });
  const attachment = await uploadAttachment(
    ctx,
    { entityType: "SUPPLIER_INVOICE", entityId: inv.id },
    file,
    screened,
  );
  const draft = await withTenantTx(ctx.organizationId, (tx) =>
    tx.supplierInvoice.findUniqueOrThrow({
      where: { id: inv.id },
      select: { companyId: true, currency: true },
    }),
  );

  // Received goods of this supplier still to invoice, in the invoice's company and currency.
  const open = (await uninvoicedReceiptLines(ctx, supplierId, draft.companyId)).filter(
    (l) => l.receipt.currency === draft.currency,
  );
  const supplierSkus = await withTenantTx(ctx.organizationId, (tx) =>
    tx.supplierProduct.findMany({
      where: { organizationId: ctx.organizationId, supplierId, supplierSku: { not: null } },
      select: { productId: true, supplierSku: true },
    }),
  );
  const skuOf = new Map(supplierSkus.map((s) => [s.productId, s.supplierSku]));
  const outcomes = matchReadLines(
    lines,
    open.map((l) => ({
      id: l.id,
      productId: l.productId,
      sku: l.product.sku,
      nameEn: l.product.nameEn,
      nameAr: l.product.nameAr,
      supplierSku: skuOf.get(l.productId) ?? null,
      uomCode: l.uom.code,
      open: new Decimal(l.open.toString()),
    })),
  );

  // Lines are numbered in the order they are added; a line that fails takes no number.
  let lineNo = 0;
  const captured: CapturedLine[] = [];
  for (const [i, line] of lines.entries()) {
    captured.push(await applyOutcome(ctx, inv.id, line, outcomes[i], () => ++lineNo));
  }
  const added = captured.filter((c) => c.status === "ADDED").length;

  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.supplierInvoiceCapture.create({
      data: {
        organizationId: ctx.organizationId,
        invoiceId: inv.id,
        attachmentId: attachment.id,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        header: {
          ...header,
          currencyMatches: !header.currency || header.currency === draft.currency,
        },
        lines: captured,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier_invoice.read_from_photo",
      entityType: "supplier_invoice",
      entityId: inv.id,
      changes: {
        number: inv.number,
        model: result.model,
        linesRead: lines.length,
        linesAdded: added,
        supplierRecognised: !input.supplierId,
      },
    });
  });
  return { id: inv.id, number: inv.number, linesRead: lines.length, linesAdded: added };
}

async function applyOutcome(
  ctx: TenantContext,
  invoiceId: string,
  line: ReadLine,
  outcome: LineOutcome,
  nextLineNo: () => number,
): Promise<CapturedLine> {
  if (outcome.status === "CHARGE")
    return { ...line, status: "CHARGE", reason: null, invoiceLineNos: [] };
  if (outcome.status === "NOT_MATCHED")
    return { ...line, status: "NOT_MATCHED", reason: outcome.reason, invoiceLineNos: [] };
  const lineNos: number[] = [];
  for (const a of outcome.allocations) {
    try {
      await addGoodsLine(ctx, invoiceId, {
        receiptLineId: a.receiptLineId,
        quantity: a.quantity,
        unitPrice: outcome.unitPrice,
      });
      lineNos.push(nextLineNo());
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const rule = typeof error.details?.rule === "string" ? error.details.rule : error.code;
      if (lineNos.length === 0)
        return { ...line, status: "NOT_ADDED", reason: rule, invoiceLineNos: [] };
      return { ...line, status: "ADDED", reason: rule, invoiceLineNos: lineNos };
    }
  }
  return { ...line, status: "ADDED", reason: null, invoiceLineNos: lineNos };
}

/** What was read for an invoice made from a photo, or null for one entered by hand. */
export async function getInvoiceCapture(ctx: TenantContext, invoiceId: string) {
  assertPermission(ctx.grants, "invoices.view");
  const row = await withTenantTx(ctx.organizationId, (tx) =>
    tx.supplierInvoiceCapture.findUnique({
      where: { organizationId_invoiceId: { organizationId: ctx.organizationId, invoiceId } },
    }),
  );
  if (!row) return null;
  return {
    model: row.model,
    createdAt: row.createdAt,
    attachmentId: row.attachmentId,
    header: row.header as unknown as ReadHeader & { currencyMatches: boolean },
    lines: row.lines as unknown as CapturedLine[],
  };
}

/** Whether invoices can be read from photos: the assistant is switched on (ADR-122). */
export async function canReadInvoicePhotos(ctx: TenantContext) {
  return (await connectedAssistant(ctx.organizationId)) !== null;
}
