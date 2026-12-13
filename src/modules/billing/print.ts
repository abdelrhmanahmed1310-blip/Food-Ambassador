import "server-only";
import type { PdfDocumentInput } from "@/server/pdf/document";
import { invoiceTitle, type InvoiceParty, type StatementLine } from "./rules";

/**
 * The platform's invoice and credit note as PDF content (DECISIONS.md
 * ADR-169), for the operator and for the organization alike: the seller and
 * buyer as copied when the statement was issued, the lines, tax and totals.
 */

type Tr = (key: string, values?: Record<string, string | number>) => string;
type Num = { toString(): string };
interface Format {
  money: (v: Num, currency: string) => string;
  price: (v: Num) => string;
  quantity: (v: Num) => string;
  date: (d: Date) => string;
}

interface IssuedStatement {
  month: string;
  currency: string;
  plan: unknown;
  lines: unknown;
  subtotal: Num;
  taxLabel: string | null;
  taxAmount: Num;
  total: Num;
  issuedAt: Date | null;
  dueOn: Date | null;
  invoiceNumber: string | null;
  seller: unknown;
  buyer: unknown;
}

const party = (p: InvoiceParty, doc: Tr) => ({
  name: p.name,
  lines: p.lines,
  facts: [
    ...(p.vatNumber ? ([[doc("vatNumber"), p.vatNumber]] as Array<[string, string]>) : []),
    ...(p.crNumber ? ([[doc("crNumber"), p.crNumber]] as Array<[string, string]>) : []),
  ],
});

export function invoicePdf(
  s: IssuedStatement & { creditNotes: ReadonlyArray<{ number: string }> },
  doc: Tr,
  platform: Tr,
  f: Format,
): PdfDocumentInput {
  const seller = s.seller as InvoiceParty;
  const buyer = s.buyer as InvoiceParty;
  const lines = s.lines as StatementLine[];
  const metric = (m: string) => platform(`metrics.${m.replace(".", "_")}`);
  return {
    title: invoiceTitle(seller, s.taxLabel) === "TAX_INVOICE" ? doc("taxInvoice") : doc("invoice"),
    number: s.invoiceNumber ?? "",
    seller: party(seller, doc),
    party: { label: doc("customer"), ...party(buyer, doc) },
    details: [
      [doc("invoiceDate"), s.issuedAt ? f.date(s.issuedAt) : ""],
      [doc("period"), s.month],
      ...(s.dueOn ? ([[doc("dueDate"), f.date(s.dueOn)]] as Array<[string, string]>) : []),
      [doc("plan"), String((s.plan as { name?: string }).name ?? "")],
      [doc("currency"), s.currency],
    ],
    columns: [
      { label: doc("item"), width: 34 },
      { label: platform("used"), width: 13, align: "right" },
      { label: platform("included"), width: 13, align: "right" },
      { label: platform("billable"), width: 13, align: "right" },
      { label: doc("unitPrice"), width: 13, align: "right" },
      { label: doc("amount"), width: 14, align: "right" },
    ],
    rows: lines.map((l) =>
      l.kind === "FEE"
        ? [platform("fee"), "", "", "", "", f.price(l.amount)]
        : [
            metric(l.metric ?? ""),
            f.quantity(l.used),
            f.quantity(l.included),
            f.quantity(l.billable),
            `${f.price(l.unitPrice)} / ${f.quantity(l.per)}`,
            f.price(l.amount),
          ],
    ),
    totals: [
      [doc("net"), f.money(s.subtotal, s.currency)],
      ...(s.taxLabel
        ? ([[s.taxLabel, f.money(s.taxAmount, s.currency)]] as Array<[string, string]>)
        : []),
      [doc("total"), f.money(s.total, s.currency)],
    ],
    notes: [
      doc("billingInvoiceNote"),
      ...(s.creditNotes.length
        ? [doc("creditNotesOnInvoice", { numbers: s.creditNotes.map((c) => c.number).join(", ") })]
        : []),
    ],
  };
}

export function creditNotePdf(
  c: { number: string; amount: Num; taxAmount: Num; reason: string; issuedAt: Date },
  s: IssuedStatement,
  doc: Tr,
  f: Format,
): PdfDocumentInput {
  const net = (Number(c.amount.toString()) - Number(c.taxAmount.toString())).toFixed(2);
  return {
    title: doc("creditNote"),
    number: c.number,
    seller: party(s.seller as InvoiceParty, doc),
    party: { label: doc("customer"), ...party(s.buyer as InvoiceParty, doc) },
    details: [
      [doc("date"), f.date(c.issuedAt)],
      [doc("againstInvoice"), s.invoiceNumber ?? ""],
      [doc("period"), s.month],
      [doc("currency"), s.currency],
    ],
    columns: [
      { label: doc("reason"), width: 58 },
      { label: doc("net"), width: 14, align: "right" },
      { label: doc("vat"), width: 14, align: "right" },
      { label: doc("amount"), width: 14, align: "right" },
    ],
    rows: [[c.reason, f.price(net), f.price(c.taxAmount), f.price(c.amount)]],
    totals: [
      [doc("net"), f.money(net, s.currency)],
      ...(s.taxLabel
        ? ([[s.taxLabel, f.money(c.taxAmount, s.currency)]] as Array<[string, string]>)
        : []),
      [doc("total"), f.money(c.amount, s.currency)],
    ],
    notes: [doc("creditNoteNote", { number: s.invoiceNumber ?? "" })],
  };
}
