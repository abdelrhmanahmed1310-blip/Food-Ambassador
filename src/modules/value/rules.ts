import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { Decimal, DECIMAL_PATTERN } from "@/lib/decimal";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * Value Realization rules (DECISIONS.md ADR-322). Pure. Three kinds of value
 * are kept apart and never added together: ESTIMATED (what was expected or
 * requested), VALIDATED (benefits someone else checked against evidence) and
 * ACTUAL (how the records moved, which says what changed, not why).
 */

export const CATEGORIES = [
  "FOOD_COST",
  "PROCUREMENT",
  "WASTE",
  "INVENTORY",
  "REVENUE",
  "MARGIN",
  "ADMIN_TIME",
  "COMPLIANCE",
  "RISK",
  "AUDIT",
  "OTHER",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Period {
  kind: "MONTH" | "YEAR";
  key: string;
  months: string[];
  from: string;
  to: string;
  /** The period just before, of the same kind. */
  previous: { key: string; from: string; to: string };
}

const lastDay = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const prevMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** A month (YYYY-MM) or a year (YYYY); anything else means the current month. */
export function periodOf(raw: string | undefined, today: string): Period {
  if (raw && /^\d{4}$/.test(raw)) {
    const y = Number(raw);
    const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`);
    return {
      kind: "YEAR",
      key: raw,
      months,
      from: `${y}-01-01`,
      to: `${y}-12-31`,
      previous: { key: String(y - 1), from: `${y - 1}-01-01`, to: `${y - 1}-12-31` },
    };
  }
  const month = raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : today.slice(0, 7);
  const prev = prevMonth(month);
  return {
    kind: "MONTH",
    key: month,
    months: [month],
    from: `${month}-01`,
    to: lastDay(month),
    previous: { key: prev, from: `${prev}-01`, to: lastDay(prev) },
  };
}

/** Months of the period an initiative was running in (started, and not yet ended, in that month). */
export function activeMonths(
  i: { status: string; startedOn: string | null; endedOn: string | null },
  months: readonly string[],
) {
  if (i.status === "PLANNED" || !i.startedOn) return 0;
  return months.filter(
    (m) => i.startedOn!.slice(0, 7) <= m && (i.endedOn === null || i.endedOn.slice(0, 7) >= m),
  ).length;
}

export type Sums = Map<string, Decimal>;

export function add(sums: Sums, currency: string, amount: Decimal) {
  sums.set(currency, (sums.get(currency) ?? new Decimal(0)).plus(amount));
}

export function listSums(sums: Sums) {
  return [...sums.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, amount]) => ({
      currency,
      amount: amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    }));
}

/** Value against subscription fees, only within one currency. */
export function returnOnFees(value: Sums, fees: Sums) {
  return [...fees.entries()]
    .filter(([, f]) => f.gt(0))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, f]) => {
      const v = value.get(currency) ?? new Decimal(0);
      return {
        currency,
        value: v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        fees: f.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        /** Value per one unit of fees, e.g. 3.2 means 3.2 × what was paid. */
        multiple: v.div(f).toDecimalPlaces(1, Decimal.ROUND_DOWN),
      };
    });
}

/** Change from one figure to another, in percent; null without a base. */
export function changePct(now: Decimal | null, before: Decimal | null) {
  if (now === null || before === null || before.isZero()) return null;
  return now.minus(before).div(before.abs()).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
}

const optionalAmount = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || (DECIMAL_PATTERN.test(v) && new Decimal(v).gte(0)), {
    error: "invalidNumber",
  });
const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || isCalendarDate(v), { error: "invalidDate" });

export const initiativeSchema = z
  .object({
    title: requiredText(200),
    category: z.enum(CATEGORIES, { error: "invalidOption" }),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, { error: "invalidCurrency" }),
    estimatedMonthly: optionalAmount,
    estimatedHours: optionalAmount,
    status: z.enum(["PLANNED", "ACTIVE"], { error: "invalidOption" }),
    startedOn: optionalDate,
    note: optionalText(1000),
  })
  .superRefine((v, c) => {
    if (v.status === "ACTIVE" && !v.startedOn)
      c.addIssue({ code: "custom", path: ["startedOn"], message: "startDateRequired" });
    if (v.estimatedMonthly === null && v.estimatedHours === null)
      c.addIssue({ code: "custom", path: ["estimatedMonthly"], message: "benefitRequired" });
  });

export const validationSchema = z
  .object({
    validatedMonthly: optionalAmount,
    validatedHours: optionalAmount,
    evidence: requiredText(1000),
  })
  .superRefine((v, c) => {
    if (v.validatedMonthly === null && v.validatedHours === null)
      c.addIssue({ code: "custom", path: ["validatedMonthly"], message: "benefitRequired" });
  });

export const startSchema = z.object({
  startedOn: z.string().trim().refine(isCalendarDate, { error: "invalidDate" }),
});

export const endSchema = z.object({
  endedOn: z.string().trim().refine(isCalendarDate, { error: "invalidDate" }),
});
