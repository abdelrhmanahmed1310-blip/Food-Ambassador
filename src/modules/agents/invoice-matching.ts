import "server-only";
import { Decimal } from "@/lib/decimal";
import { hasPermission } from "@/modules/access/authorize";
import { uninvoicedReceiptLines } from "@/modules/invoices/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import { creditRequest, type Finding, type InvoiceMatchingSettings } from "./rules";

/**
 * The invoice matching agent (DECISIONS.md ADR-142): for draft supplier
 * invoices that fail the 3-way match (ADR-038) and wait for approval, it
 * says what does not match and works out what the supplier billed beyond the
 * order and the receipt. Above the set minimum it proposes accepting the
 * invoice and asking the supplier for a credit note of that amount — the
 * approver's own exception approval, under the usual rule that the person
 * who entered the invoice may not approve it. It also reports printed totals
 * that do not add up (no credit request until they do) and received goods
 * not invoiced after a number of days.
 * Nothing is sent to a supplier.
 */

const dec = (v: { toString(): string } | null | undefined) =>
  v === null || v === undefined ? null : new Decimal(v.toString());

export function canRunInvoiceMatching(ctx: TenantContext) {
  return hasPermission(ctx.grants, "invoices.manage");
}

export async function runInvoiceMatching(
  ctx: TenantContext,
  settings: InvoiceMatchingSettings,
  count: () => void,
) {
  const org = ctx.organizationId;
  const minimum = new Decimal(settings.minCreditAmount);
  const invoices = await withTenantTx(org, (tx) =>
    tx.supplierInvoice.findMany({
      where: {
        organizationId: org,
        status: "DRAFT",
        matchStatus: "EXCEPTION",
        exceptionApprovedAt: null,
      },
      select: {
        id: true,
        number: true,
        supplierInvoiceNo: true,
        invoiceDate: true,
        currency: true,
        printedGross: true,
        grossAmount: true,
        supplier: { select: { code: true, name: true } },
        lines: {
          where: { kind: "GOODS" },
          orderBy: { lineNo: "asc" },
          select: {
            lineNo: true,
            match: true,
            quantity: true,
            quantityBase: true,
            unitPrice: true,
            orderedUnitPrice: true,
            quantityVariance: true,
            priceVariance: true,
            product: { select: { sku: true } },
          },
        },
      },
      orderBy: { invoiceDate: "asc" },
      take: 200,
    }),
  );
  count();
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  for (const inv of invoices) {
    const base = {
      number: inv.number,
      supplier: inv.supplier.code,
      currency: inv.currency,
    };
    const printed = new Decimal(inv.printedGross.toString());
    const computed = new Decimal(inv.grossAmount.toString());
    const totalOk = printed.toDecimalPlaces(2).equals(computed.toDecimalPlaces(2));
    if (!totalOk)
      findings.push({
        severity: "WARNING",
        code: "INVOICE_TOTAL_MISMATCH",
        params: { ...base, printed: printed.toFixed(2), computed: computed.toFixed(2) },
        link: `purchasing/invoices/${inv.id}`,
      });
    const lines = inv.lines
      .filter((l) => l.match !== "MATCHED" && l.match !== "NOT_APPLICABLE")
      .map((l) => ({
        lineNo: l.lineNo,
        sku: l.product?.sku ?? null,
        match: l.match,
        quantity: new Decimal(l.quantity.toString()),
        quantityBase: dec(l.quantityBase),
        unitPrice: new Decimal(l.unitPrice.toString()),
        orderedUnitPrice: dec(l.orderedUnitPrice),
        quantityVariance: dec(l.quantityVariance),
        priceVariance: dec(l.priceVariance),
      }));
    if (lines.length === 0) continue;
    const credit = creditRequest(lines);
    findings.push({
      severity: "WARNING",
      code: "INVOICE_EXCEPTION",
      params: { ...base, lines: lines.length, amount: credit.total.toFixed(2) },
      link: `purchasing/invoices/${inv.id}`,
    });
    // A printed total that does not add up is usually a keying error: it is fixed
    // first, never accepted along with a credit request.
    if (totalOk && credit.total.gt(0) && credit.total.gte(minimum))
      proposals.push({
        kind: "CREDIT_REQUEST",
        title: `${inv.number} · ${inv.supplier.name}`,
        detail: {
          invoiceNumber: inv.number,
          supplierInvoiceNo: inv.supplierInvoiceNo,
          supplier: inv.supplier.name,
          supplierCode: inv.supplier.code,
          currency: inv.currency,
          total: credit.total.toFixed(2),
          lines: credit.lines.map((l) => {
            const src = lines.find((x) => x.lineNo === l.lineNo)!;
            return {
              lineNo: l.lineNo,
              sku: l.sku,
              reason: l.reason,
              amount: l.amount.toFixed(2),
              invoicedPrice: src.unitPrice.toFixed(),
              orderedPrice: src.orderedUnitPrice?.toFixed() ?? null,
            };
          }),
        },
        entityType: "supplier_invoice",
        entityId: inv.id,
      });
  }

  // Received goods not invoiced after the set number of days, per supplier.
  const cutoff = new Date(
    `${addDays(businessDate(ctx.timeZone), -settings.uninvoicedAfterDays)}T00:00:00Z`,
  );
  const canSeeReceipts = hasPermission(ctx.grants, "invoices.view");
  const suppliers = !canSeeReceipts
    ? []
    : await withTenantTx(org, (tx) =>
        tx.supplier.findMany({
          where: {
            organizationId: org,
            receipts: { some: { status: "POSTED", receivedAt: { lt: cutoff } } },
          },
          select: { id: true, code: true },
          orderBy: { code: "asc" },
          take: 100,
        }),
      );
  count();
  for (const s of suppliers) {
    const open = (await uninvoicedReceiptLines(ctx, s.id)).filter(
      (l) => l.receipt.receivedAt < cutoff,
    );
    count();
    if (open.length === 0) continue;
    findings.push({
      severity: "INFO",
      code: "UNINVOICED_RECEIPTS",
      params: {
        supplier: s.code,
        receipts: new Set(open.map((l) => l.receipt.number)).size,
        days: settings.uninvoicedAfterDays,
      },
      link: "purchasing/invoices",
    });
  }
  // Invoices read from a photo (ADR-284): what was read but is not on the
  // draft, prices off the supplier's price list, and drafts left waiting.
  const photo = await photoDraftChecks(ctx, settings);
  count();
  findings.push(...photo.findings);
  proposals.push(...photo.proposals);

  const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    summary: {
      exceptions: invoices.length,
      proposals: proposals.length,
      photoDrafts: photo.drafts,
    },
    findings,
    proposals,
  };
}

/**
 * Drafts made from a photo (ADR-273) that still need a person (ADR-284).
 * A misread is possible, so the agent checks what the person reviews:
 *   - lines read but not on the draft, while its total still differs from
 *     the printed one (once they match, everything read is accounted for);
 *   - goods lines priced beyond the tolerance from the supplier's price list
 *     (the last price for that product, in the same unit);
 *   - drafts not posted after the set number of days: one follow-up each,
 *     to check against the photo and post.
 */
async function photoDraftChecks(ctx: TenantContext, settings: InvoiceMatchingSettings) {
  const org = ctx.organizationId;
  const cutoff = new Date(Date.now() - settings.photoDraftDays * 86_400_000);
  const drafts = await withTenantTx(org, (tx) =>
    tx.supplierInvoice.findMany({
      where: { organizationId: org, status: "DRAFT", capture: { isNot: null } },
      select: {
        id: true,
        number: true,
        supplierId: true,
        currency: true,
        printedGross: true,
        grossAmount: true,
        createdAt: true,
        supplier: { select: { code: true, name: true } },
        capture: { select: { lines: true, createdAt: true } },
        lines: {
          where: { kind: "GOODS" },
          select: {
            lineNo: true,
            productId: true,
            uomId: true,
            unitPrice: true,
            product: { select: { sku: true } },
          },
        },
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    }),
  );
  const prices = drafts.length
    ? await withTenantTx(org, (tx) =>
        tx.supplierProduct.findMany({
          where: {
            organizationId: org,
            archivedAt: null,
            lastUnitPrice: { not: null },
            supplierId: { in: [...new Set(drafts.map((d) => d.supplierId))] },
          },
          select: { supplierId: true, productId: true, purchaseUomId: true, lastUnitPrice: true },
        }),
      )
    : [];
  const priceOf = new Map(
    prices.map((p) => [`${p.supplierId}:${p.productId}:${p.purchaseUomId}`, p.lastUnitPrice!]),
  );
  const tolerance = new Decimal(settings.priceListTolerancePercent).dividedBy(100);
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  for (const d of drafts) {
    const base = { number: d.number, supplier: d.supplier.code, currency: d.currency };
    const link = `purchasing/invoices/${d.id}`;
    const read = (d.capture?.lines ?? []) as Array<{ status: string; description: string }>;
    const left = read.filter((l) => l.status !== "ADDED");
    const totalOk = new Decimal(d.printedGross.toString())
      .toDecimalPlaces(2)
      .equals(new Decimal(d.grossAmount.toString()).toDecimalPlaces(2));
    if (left.length && !totalOk)
      findings.push({
        severity: "WARNING",
        code: "PHOTO_LINES_LEFT",
        params: {
          ...base,
          count: left.length,
          examples: left
            .slice(0, 3)
            .map((l) => l.description)
            .join(", "),
        },
        link,
      });
    if (tolerance.gt(0)) {
      const off = d.lines.filter((l) => {
        const listed =
          l.productId && l.uomId
            ? priceOf.get(`${d.supplierId}:${l.productId}:${l.uomId}`)
            : undefined;
        if (!listed || new Decimal(listed.toString()).isZero()) return false;
        const p = new Decimal(listed.toString());
        return new Decimal(l.unitPrice.toString()).minus(p).abs().dividedBy(p).gt(tolerance);
      });
      if (off.length)
        findings.push({
          severity: "WARNING",
          code: "PHOTO_PRICE_OFF_LIST",
          params: {
            ...base,
            count: off.length,
            percent: settings.priceListTolerancePercent,
            examples: off
              .slice(0, 3)
              .map((l) => l.product?.sku ?? `#${l.lineNo}`)
              .join(", "),
          },
          link,
        });
    }
    if (d.createdAt < cutoff) {
      const days = Math.floor((Date.now() - d.createdAt.getTime()) / 86_400_000);
      findings.push({
        severity: "INFO",
        code: "PHOTO_DRAFT_WAITING",
        params: { ...base, days },
        link,
      });
      proposals.push({
        kind: "FOLLOW_UP",
        title: `${d.number} · ${d.supplier.name} · read from a photo ${days} days ago`.slice(
          0,
          200,
        ),
        detail: {
          agentKind: "INVOICE_MATCHING",
          invoiceId: d.id,
          nextStep: {
            kind: "CHECK",
            title: {
              en: `Check and post ${d.number} (${d.supplier.name})`,
              ar: `راجع ${d.number} (${d.supplier.name}) ورحّلها`,
            },
            body: {
              en: `This invoice was read from a photo ${days} days ago and is still a draft. Check its lines against the photo on the invoice, add what is missing, and post it — or cancel it if it was entered twice.`,
              ar: `قُرئت هذه الفاتورة من صورة قبل ${days} يومًا وما زالت مسودة. راجع بنودها مقابل الصورة المرفقة، وأضف الناقص، ثم رحّلها — أو ألغها إن أُدخلت مرتين.`,
            },
          },
        },
        // Apart from a credit request on the same invoice.
        entityType: "supplier_invoice_photo",
        entityId: d.id,
      });
    }
  }
  return { findings, proposals, drafts: drafts.length };
}
