import type { Decimal } from "@/lib/decimal";
import { supplierPerformance, type PerformanceInput } from "@/modules/procurement/rules";

/**
 * Rules of the supplier delivery agent (DECISIONS.md ADR-286). Pure: the
 * runner reads each supplier's posted receipts, finished orders and orders
 * past their expected date; these rules judge them against the agent's
 * limits with the same arithmetic as the supplier scorecard.
 */

export interface DeliveryLimits {
  /** Fewer receipts in the period than this and rates are not judged. */
  minReceipts: number;
  /** On time below this percent is reported. */
  onTimePercent: number;
  /** Ordered quantity received below this percent is reported. */
  fillPercent: number;
  /** Rejected above this percent of what arrived is reported. */
  rejectPercent: number;
}

export interface SupplierDeliveries {
  receipts: PerformanceInput["receipts"];
  finishedOrders: PerformanceInput["finishedOrders"];
  /** Approved or partly received orders past their expected date (and the grace days). */
  overdue: ReadonlyArray<{ number: string; expectedOn: string }>;
}

const pct = (r: Decimal | null) => (r === null ? null : r.times(100).toDecimalPlaces(0));

/** Days between two ISO dates (b − a). */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function judgeSupplier(input: SupplierDeliveries, limits: DeliveryLimits) {
  const perf = supplierPerformance({
    receipts: input.receipts,
    finishedOrders: input.finishedOrders,
  });
  const lateDays = input.receipts
    .filter((r) => r.expectedOn !== null && r.receivedOn > r.expectedOn)
    .map((r) => daysBetween(r.expectedOn as string, r.receivedOn));
  const avgDaysLate = lateDays.length
    ? Math.ceil(lateDays.reduce((a, d) => a + d, 0) / lateDays.length)
    : 0;
  const enough = perf.receipts >= limits.minReceipts;
  const onTime = pct(perf.onTimeRate);
  const fill = pct(perf.fillRate);
  const rejected = pct(perf.rejectionRate);
  const late = enough && onTime !== null && onTime.lt(limits.onTimePercent);
  const short = enough && fill !== null && fill.lt(limits.fillPercent);
  const rejects = enough && rejected !== null && rejected.gt(limits.rejectPercent);
  return {
    receipts: perf.receipts,
    onTime,
    fill,
    rejected,
    avgDaysLate,
    late,
    short,
    rejects,
    overdue: input.overdue,
    flagged: late || short || rejects || input.overdue.length > 0,
  };
}
export type SupplierJudgement = ReturnType<typeof judgeSupplier>;

/**
 * What deliveries took, in days from the order's approval to the receipt
 * (ADR-291): the median, rounded up, so one very late delivery does not
 * set it. Null without enough deliveries.
 */
export function measuredLeadDays(days: readonly number[], minReceipts: number): number | null {
  const xs = days.filter((d) => d >= 0).sort((a, b) => a - b);
  if (xs.length === 0 || xs.length < minReceipts) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : Math.ceil((xs[mid - 1]! + xs[mid]!) / 2);
}

/** Propose the measured lead time when none is set or it is off by at least `gap` days. */
export function leadTimeChange(
  current: number | null,
  measured: number | null,
  gap: number,
): number | null {
  if (measured === null || gap === 0) return null;
  if (current === null || Math.abs(measured - current) >= gap) return measured;
  return null;
}

/** The follow-up's message to agree with the supplier, in English and Arabic. */
export function deliveryFollowUp(supplier: string, j: SupplierJudgement, periodDays: number) {
  const en: string[] = [];
  const ar: string[] = [];
  if (j.late) {
    en.push(
      `Only ${j.onTime}% of ${j.receipts} deliveries in the last ${periodDays} days came on the expected day, ${j.avgDaysLate} day(s) late on average.`,
    );
    ar.push(
      `وصل ${j.onTime}% فقط من ${j.receipts} توريدات في آخر ${periodDays} يومًا في الموعد المتوقع، بتأخير ${j.avgDaysLate} يوم في المتوسط.`,
    );
  }
  if (j.short) {
    en.push(`Only ${j.fill}% of what was ordered was received on finished orders.`);
    ar.push(`لم يُستلم سوى ${j.fill}% من الكميات المطلوبة في الطلبات المكتملة.`);
  }
  if (j.rejects) {
    en.push(`${j.rejected}% of what arrived was rejected at receiving.`);
    ar.push(`رُفض ${j.rejected}% مما وصل عند الاستلام.`);
  }
  if (j.overdue.length) {
    const list = j.overdue
      .slice(0, 5)
      .map((o) => `${o.number} (${o.expectedOn})`)
      .join(", ");
    en.push(`Still not delivered: ${list}.`);
    ar.push(`لم تُورَّد بعد: ${list}.`);
  }
  en.push(
    j.late && j.avgDaysLate > 0
      ? `Agree delivery days with ${supplier}, and until it improves order ${j.avgDaysLate} day(s) earlier.`
      : `Agree with ${supplier} how this will be put right.`,
  );
  ar.push(
    j.late && j.avgDaysLate > 0
      ? `اتفق مع ${supplier} على أيام التوريد، وحتى يتحسن الأمر اطلب قبل ${j.avgDaysLate} يوم.`
      : `اتفق مع ${supplier} على طريقة المعالجة.`,
  );
  return { en: en.join(" "), ar: ar.join(" ") };
}
