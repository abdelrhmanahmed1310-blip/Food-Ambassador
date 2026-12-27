import { z } from "zod";
import { entitlementSchema } from "./entitlement-rules";
import { Decimal } from "@/lib/decimal";
import { USAGE_METRICS, type UsageMetric } from "@/modules/usage/rules";

/**
 * Plans and statements (DECISIONS.md ADR-147). Pure. Every price comes from
 * the platform operator; nothing here has a default price but zero.
 */

const amount = (maxScale: number) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{1,12}(\\.\\d{1,${maxScale}})?$`), { error: "invalidDecimal" });

export const metricPricing = z.object({
  /** Included in the monthly fee. */
  included: z.coerce.number().int().min(0).max(1_000_000_000_000).default(0),
  /** Price for each `per` units beyond what is included. */
  unitPrice: amount(8).default("0"),
  /** 1, 1 000 or 1 000 000 units (tokens are priced per thousand or million). */
  per: z.coerce
    .number()
    .refine((v) => [1, 1000, 1_000_000].includes(v), { error: "invalidOption" })
    .default(1),
});
export type MetricPricing = z.infer<typeof metricPricing>;

export const planSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,39}$/, { error: "invalidCode" }),
  name: z.string().trim().min(1, { error: "required" }).max(100),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, { error: "invalidCurrency" }),
  monthlyFee: amount(4),
  pricing: z.partialRecord(z.enum(USAGE_METRICS), metricPricing).default({}),
  // What the plan includes (ADR-317).
  ...entitlementSchema.shape,
});
export type PlanInput = z.infer<typeof planSchema>;

export interface StatementLine {
  kind: "FEE" | "USAGE";
  metric: UsageMetric | null;
  used: number;
  included: number;
  billable: number;
  unitPrice: string;
  per: number;
  amount: string;
}

/**
 * A month's statement: the fee, then each priced metric — what was used, what
 * the plan includes, what is beyond it, and its price — rounded to the cent
 * per line. Metrics the plan does not price are listed at no charge.
 */
export function computeStatement(
  plan: { monthlyFee: string; pricing: Partial<Record<UsageMetric, MetricPricing>> },
  used: Partial<Record<UsageMetric, number>>,
): { lines: StatementLine[]; total: string } {
  const lines: StatementLine[] = [
    {
      kind: "FEE",
      metric: null,
      used: 0,
      included: 0,
      billable: 0,
      unitPrice: new Decimal(plan.monthlyFee).toFixed(2),
      per: 1,
      amount: new Decimal(plan.monthlyFee).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    },
  ];
  for (const metric of USAGE_METRICS) {
    const p = plan.pricing[metric] ?? { included: 0, unitPrice: "0", per: 1 };
    const u = used[metric] ?? 0;
    if (u === 0 && !plan.pricing[metric]) continue;
    // An item the plan does not price is shown as used, with nothing charged.
    const billable = plan.pricing[metric] ? Math.max(u - p.included, 0) : 0;
    const charge = new Decimal(billable)
      .dividedBy(p.per)
      .times(p.unitPrice)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    lines.push({
      kind: "USAGE",
      metric,
      used: u,
      included: p.included,
      billable,
      unitPrice: p.unitPrice,
      per: p.per,
      amount: charge.toFixed(2),
    });
  }
  const total = lines.reduce((a, l) => a.plus(l.amount), new Decimal(0));
  return { lines, total: total.toFixed(2) };
}

/** The operator list: comma-separated emails, case and spaces ignored. */
export function isListedEmail(list: string | undefined, email: string): boolean {
  return (list ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.trim().toLowerCase());
}

/** Thresholds a limit warning is sent at (ADR-147). */
export const WARN_AT = [80, 100] as const;
export function crossedThreshold(used: number, limit: number | null): 80 | 100 | null {
  if (limit === null) return null;
  if (limit === 0 || used >= limit) return 100;
  return used * 100 >= limit * 80 ? 80 : null;
}

// ─── Tax and payments (ADR-166) ───

/**
 * The tax an operator enters for an organization: a label as it should read
 * on the statement (e.g. "VAT 15%") and a percent. Nothing is preset; both
 * empty means no tax.
 */
export const taxSchema = z
  .object({
    label: z.string().trim().max(40).default(""),
    percent: z
      .string()
      .trim()
      .regex(/^(\d{1,3})(\.\d{1,4})?$|^$/, { error: "invalidDecimal" })
      .default(""),
  })
  .transform((v, c) => {
    if (!v.label && !v.percent) return null;
    if (!v.label || !v.percent) {
      c.addIssue({ code: "custom", path: [v.label ? "percent" : "label"], message: "required" });
      return z.NEVER;
    }
    if (new Decimal(v.percent).gt(100)) {
      c.addIssue({ code: "custom", path: ["percent"], message: "tooLarge" });
      return z.NEVER;
    }
    return { label: v.label, percent: new Decimal(v.percent).toFixed(4) };
  });
export type BillingTax = { label: string; percent: string } | null;

/** Subtotal, tax at the organization's percent (rounded half up to the cent) and total. */
export function withTax(subtotal: string, tax: BillingTax) {
  const sub = new Decimal(subtotal);
  const amount = tax
    ? sub.times(tax.percent).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);
  return {
    subtotal: sub.toFixed(2),
    taxLabel: tax?.label ?? null,
    taxPercent: tax?.percent ?? null,
    taxAmount: amount.toFixed(2),
    total: sub.plus(amount).toFixed(2),
  };
}

export const PAYMENT_METHODS = ["BANK_TRANSFER", "CARD", "CASH", "OTHER"] as const;

export const paymentSchema = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,2})?$/, { error: "invalidDecimal" })
    .refine((v) => new Decimal(v).gt(0), { error: "mustBePositive" }),
  paidOn: z.iso.date({ error: "invalidDate" }),
  method: z.enum(PAYMENT_METHODS, { error: "invalidOption" }),
  reference: z.string().trim().max(100).optional(),
});

export type PaymentStatus = "PAID" | "PART_PAID" | "UNPAID" | "CREDITED";

/**
 * Where an issued statement stands from its payments that are not voided and
 * its credit notes (ADR-166, ADR-168): paid, credited, the balance, the
 * status, and whether it is overdue (a balance after its due date). CREDITED
 * is a statement cleared by credit notes alone.
 */
export function paymentPosition(
  total: string,
  payments: ReadonlyArray<{ amount: string; voided: boolean }>,
  dueOn: string | null,
  today: string,
  credited = "0",
) {
  const paid = payments
    .filter((p) => !p.voided)
    .reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
  const credit = new Decimal(credited);
  const balance = Decimal.max(new Decimal(total).minus(credit).minus(paid), 0);
  const status: PaymentStatus = balance.isZero()
    ? credit.gt(0) && paid.isZero()
      ? "CREDITED"
      : "PAID"
    : paid.gt(0)
      ? "PART_PAID"
      : "UNPAID";
  return {
    paid: paid.toFixed(2),
    credited: credit.toFixed(2),
    balance: balance.toFixed(2),
    status,
    overdue: !balance.isZero() && dueOn !== null && dueOn < today,
  };
}

type Num = { toString(): string };

/** paymentPosition from a statement row with its payments and credit notes. */
export function statementPosition(
  s: {
    total: Num;
    dueOn: Date | null;
    payments: ReadonlyArray<{ amount: Num; voidedAt: Date | null }>;
    creditNotes: ReadonlyArray<{ amount: Num }>;
  },
  today: string,
) {
  return paymentPosition(
    s.total.toString(),
    s.payments.map((p) => ({ amount: p.amount.toString(), voided: p.voidedAt !== null })),
    s.dueOn ? s.dueOn.toISOString().slice(0, 10) : null,
    today,
    s.creditNotes.reduce((sum, c) => sum.plus(c.amount.toString()), new Decimal(0)).toFixed(2),
  );
}

/** A credit note the operator gives on an issued statement (ADR-168). */
export const creditSchema = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,2})?$/, { error: "invalidDecimal" })
    .refine((v) => new Decimal(v).gt(0), { error: "mustBePositive" }),
  reason: z.string().trim().min(1, { error: "required" }).max(300),
});

/**
 * The tax inside a credit note: credits are given including tax, at the
 * statement's own percent, so the tax part is amount × p ÷ (100 + p),
 * rounded half up to the cent.
 */
export function taxInCredit(amount: string, taxPercent: string | null): string {
  if (!taxPercent) return "0.00";
  const p = new Decimal(taxPercent);
  return new Decimal(amount)
    .times(p)
    .dividedBy(p.plus(100))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

/** Which overdue week it is (0 the first week after the due date), for one reminder a week. */
export function overdueWeek(dueOn: string, today: string): number {
  const days = Math.round((Date.parse(today) - Date.parse(dueOn)) / 86_400_000);
  return Math.max(Math.floor((days - 1) / 7), 0);
}

// ─── Invoices (ADR-169) ───

/** The platform's seller details, as the operator enters them. */
export const profileSchema = z.object({
  legalName: z.string().trim().min(1, { error: "required" }).max(200),
  address: z.string().trim().max(500).default(""),
  vatNumber: z
    .string()
    .trim()
    .max(20)
    .default("")
    .transform((v) => v || null),
  crNumber: z
    .string()
    .trim()
    .max(20)
    .default("")
    .transform((v) => v || null),
});

/** A party on an invoice, as copied into the statement when issued. */
export interface InvoiceParty {
  name: string;
  lines: string[];
  vatNumber: string | null;
  crNumber: string | null;
}

/** A tax invoice needs the seller's VAT number and tax on the statement; otherwise an invoice. */
export function invoiceTitle(
  seller: InvoiceParty | null,
  taxLabel: string | null,
): "TAX_INVOICE" | "INVOICE" {
  return seller?.vatNumber && taxLabel ? "TAX_INVOICE" : "INVOICE";
}

/** The next number in a yearly series such as INV-2026-00001 or CN-2026-0001. */
export function nextNumber(prefix: string, year: number, last: string | null, digits: number) {
  const n = last ? Number(last.split("-")[2]) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(digits, "0")}`;
}
