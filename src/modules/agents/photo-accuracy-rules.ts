import { Decimal } from "@/lib/decimal";

/**
 * How well documents read from photos held up (DECISIONS.md ADR-289). Pure:
 * what Claude filled in on an invoice is compared with the invoice as it was
 * posted — each line kept as filled, corrected (quantity or price changed),
 * or removed, and lines people added by hand.
 */

export interface FilledLine {
  lineNo: number;
  quantity: string;
  unitPrice: string;
}

export interface InvoiceCheck {
  kept: number;
  corrected: number;
  removed: number;
  addedByHand: number;
  /** Lines read but not filled in (not matched, or refused), for a person to enter. */
  notFilled: number;
  /** The invoice number or date was changed after reading. */
  headerCorrected: boolean;
}

const same = (a: string, b: { toString(): string }) => new Decimal(a).eq(new Decimal(b.toString()));

export function checkInvoice(input: {
  filled: readonly FilledLine[];
  notFilled: number;
  posted: ReadonlyArray<{
    lineNo: number;
    quantity: { toString(): string };
    unitPrice: { toString(): string };
  }>;
  read: { invoiceNumber: string | null; invoiceDate: string | null };
  final: { invoiceNumber: string; invoiceDate: string };
}): InvoiceCheck {
  const byNo = new Map(input.posted.map((l) => [l.lineNo, l]));
  const filledNos = new Set(input.filled.map((l) => l.lineNo));
  let kept = 0;
  let corrected = 0;
  let removed = 0;
  for (const f of input.filled) {
    const p = byNo.get(f.lineNo);
    if (!p) removed++;
    else if (same(f.quantity, p.quantity) && same(f.unitPrice, p.unitPrice)) kept++;
    else corrected++;
  }
  return {
    kept,
    corrected,
    removed,
    addedByHand: input.posted.filter((l) => !filledNos.has(l.lineNo)).length,
    notFilled: input.notFilled,
    headerCorrected:
      (input.read.invoiceNumber !== null &&
        input.read.invoiceNumber !== input.final.invoiceNumber) ||
      (input.read.invoiceDate !== null && input.read.invoiceDate !== input.final.invoiceDate),
  };
}

export interface AccuracyTotals {
  invoices: number;
  kept: number;
  corrected: number;
  removed: number;
  addedByHand: number;
  notFilled: number;
  headersCorrected: number;
  /** Lines kept as filled, of those filled; null with none filled. */
  keptPercent: number | null;
}

export function addUp(checks: readonly InvoiceCheck[]): AccuracyTotals {
  const sum = (f: (c: InvoiceCheck) => number) => checks.reduce((a, c) => a + f(c), 0);
  const kept = sum((c) => c.kept);
  const filled = kept + sum((c) => c.corrected) + sum((c) => c.removed);
  return {
    invoices: checks.length,
    kept,
    corrected: sum((c) => c.corrected),
    removed: sum((c) => c.removed),
    addedByHand: sum((c) => c.addedByHand),
    notFilled: sum((c) => c.notFilled),
    headersCorrected: sum((c) => (c.headerCorrected ? 1 : 0)),
    keptPercent: filled === 0 ? null : Math.round((kept / filled) * 100),
  };
}
