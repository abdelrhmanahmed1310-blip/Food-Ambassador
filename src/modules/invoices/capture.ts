import "server-only";
import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import { screenFile, uploadAttachment } from "@/modules/attachments/service";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { readDocumentAsJson } from "@/modules/assistant/documents";
import { connectedAssistant } from "@/modules/assistant/service";
import { businessDate } from "@/modules/inventory/rules";
import { optionalUuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withinLimit } from "@/modules/usage/service";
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
  /** What was filled in on each of those lines, to see later what people corrected (ADR-289). */
  entered?: Array<{ lineNo: number; quantity: string; unitPrice: string }>;
};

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

  const result = await readDocumentAsJson(
    ctx.organizationId,
    assistant,
    { bytes: file.bytes, contentType: screened.contentType },
    {
      system: CAPTURE_SYSTEM_PROMPT,
      schema: CAPTURE_SCHEMA,
      instruction: "Read this supplier invoice.",
      parse: parseCapture,
    },
  );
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
      where: { organizationId: ctx.organizationId, supplierId, archivedAt: null },
      select: { productId: true, supplierSku: true, readNames: true },
    }),
  );
  const skuOf = new Map(supplierSkus.map((s) => [s.productId, s.supplierSku]));
  // Wordings learned from this supplier's earlier invoices (ADR-292).
  const namesOf = new Map(supplierSkus.map((s) => [s.productId, s.readNames]));
  const outcomes = matchReadLines(
    lines,
    open.map((l) => ({
      id: l.id,
      productId: l.productId,
      sku: l.product.sku,
      nameEn: l.product.nameEn,
      nameAr: l.product.nameAr,
      supplierSku: skuOf.get(l.productId) ?? null,
      readNames: namesOf.get(l.productId) ?? [],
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
  const entered: NonNullable<CapturedLine["entered"]> = [];
  for (const a of outcome.allocations) {
    try {
      await addGoodsLine(ctx, invoiceId, {
        receiptLineId: a.receiptLineId,
        quantity: a.quantity,
        unitPrice: outcome.unitPrice,
      });
      const lineNo = nextLineNo();
      lineNos.push(lineNo);
      entered.push({ lineNo, quantity: a.quantity, unitPrice: outcome.unitPrice });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const rule = typeof error.details?.rule === "string" ? error.details.rule : error.code;
      if (lineNos.length === 0)
        return { ...line, status: "NOT_ADDED", reason: rule, invoiceLineNos: [] };
      return { ...line, status: "ADDED", reason: rule, invoiceLineNos: lineNos, entered };
    }
  }
  return { ...line, status: "ADDED", reason: null, invoiceLineNos: lineNos, entered };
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
