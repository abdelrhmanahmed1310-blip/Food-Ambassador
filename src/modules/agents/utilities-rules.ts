import { Decimal } from "@/lib/decimal";

/**
 * The energy & utilities agent's judgement for one branch and month
 * (DECISIONS.md ADR-262), from posted utility expenses and POS net sales in
 * the branch's currency. Pure; the runner gathers the figures.
 */
export interface MonthFigures {
  utilities: Decimal;
  sales: Decimal;
}

export type UtilitiesFlag = "SHARE_HIGH" | "RISE" | "OVER_BUDGET" | "NOT_RECORDED" | "METER_SPIKE";

/** At least this many earlier months with utilities make a baseline. */
export const BASELINE_MIN_MONTHS = 2;

const pct = (part: Decimal, whole: Decimal) => part.div(whole).times(100);
const avg = (xs: readonly Decimal[]) =>
  xs.reduce((a, x) => a.plus(x), new Decimal(0)).div(xs.length);

export function judgeUtilities(input: {
  month: MonthFigures;
  /** The months before, newest first; months with no utilities recorded are left out of the baseline. */
  before: readonly MonthFigures[];
  budget: Decimal | null;
  maxSharePercent: number;
  risePercent: number;
}) {
  const { month, budget } = input;
  const flags: UtilitiesFlag[] = [];
  if (month.utilities.isZero()) {
    if (month.sales.gt(0)) flags.push("NOT_RECORDED");
    return { flags, share: null, rise: null, salesChange: null, average: null };
  }
  const share = month.sales.gt(0) ? pct(month.utilities, month.sales) : null;
  if (share && share.gt(input.maxSharePercent)) flags.push("SHARE_HIGH");

  const base = input.before.filter((m) => m.utilities.gt(0));
  let rise: Decimal | null = null;
  let salesChange: Decimal | null = null;
  let average: Decimal | null = null;
  if (base.length >= BASELINE_MIN_MONTHS) {
    average = avg(base.map((m) => m.utilities));
    rise = pct(month.utilities.minus(average), average);
    const avgSales = avg(base.map((m) => m.sales));
    salesChange = avgSales.gt(0) ? pct(month.sales.minus(avgSales), avgSales) : null;
    // Use that grew faster than trade: sales growth excuses the same growth in utilities.
    const excused = salesChange && salesChange.gt(0) ? salesChange : new Decimal(0);
    if (rise.gte(input.risePercent) && rise.minus(excused).gte(input.risePercent))
      flags.push("RISE");
  }
  if (budget && budget.gt(0) && month.utilities.gt(budget)) flags.push("OVER_BUDGET");
  return { flags, share, rise, salesChange, average };
}

/** The last full calendar month before `today` (YYYY-MM-DD), and the `n` months before it, as YYYY-MM. */
export function monthsBack(today: string, n: number): { month: string; before: string[] } {
  let [y, m] = today.split("-").map(Number) as [number, number];
  const step = () => {
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
    return `${y}-${String(m).padStart(2, "0")}`;
  };
  const month = step();
  const before = Array.from({ length: n }, step);
  return { month, before };
}

/** The first day of the month after `month` (YYYY-MM). */
export function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/** The follow-up for a branch, in English and Arabic (ADR-262). */
export function utilitiesFollowUp(input: {
  branch: string;
  month: string;
  currency: string;
  /** The month's utility bills; null when only meter readings prompt it. */
  utilities: string | null;
  flags: readonly UtilitiesFlag[];
  share: string | null;
  rise: string | null;
  budget: string | null;
  /** Meters whose use per day jumped in the latest readings (ADR-268). */
  meterSpikes?: ReadonlyArray<{ meter: string; rise: string }>;
}) {
  const en: string[] = [];
  const ar: string[] = [];
  const { branch, month, currency, utilities } = input;
  if (utilities !== null) {
    en.push(`Utilities at ${branch} in ${month}: ${utilities} ${currency}.`);
    ar.push(`المرافق في ${branch} خلال ${month}: ${utilities} ${currency}.`);
  }
  const meterEn: Record<string, string> = {
    ELECTRICITY: "Electricity",
    WATER: "Water",
    GAS: "Gas",
  };
  const meterAr: Record<string, string> = {
    ELECTRICITY: "الكهرباء",
    WATER: "المياه",
    GAS: "الغاز",
  };
  for (const m of input.meterSpikes ?? []) {
    en.push(
      `${meterEn[m.meter] ?? m.meter} use per day at ${branch} rose ${m.rise}% in the latest meter readings, more than sales.`,
    );
    ar.push(
      `ارتفع استهلاك ${meterAr[m.meter] ?? m.meter} اليومي في ${branch} بنسبة ${m.rise}٪ في آخر قراءات العداد، أكثر من المبيعات.`,
    );
  }
  if (input.flags.includes("SHARE_HIGH") && input.share) {
    en.push(`That is ${input.share}% of sales, above the agent's limit.`);
    ar.push(`أي ${input.share}٪ من المبيعات، فوق حد الوكيل.`);
  }
  if (input.flags.includes("RISE") && input.rise) {
    en.push(`It is ${input.rise}% above the months before, more than sales grew.`);
    ar.push(`وهي أعلى بنسبة ${input.rise}٪ من الأشهر السابقة، أكثر من نمو المبيعات.`);
  }
  if (input.flags.includes("OVER_BUDGET") && input.budget) {
    en.push(`The budget for the month was ${input.budget} ${currency}.`);
    ar.push(`كانت ميزانية الشهر ${input.budget} ${currency}.`);
  }
  en.push(
    "Check the bills for errors or tariff changes, then equipment left running, fridge seals, thermostat settings and opening routines.",
  );
  ar.push(
    "راجع الفواتير بحثًا عن أخطاء أو تغيّر في التعرفة، ثم الأجهزة التي تُترك تعمل، وعوازل الثلاجات، وضبط منظمات الحرارة، وروتين الافتتاح والإغلاق.",
  );
  return {
    title: {
      en: `Review energy and utilities at ${branch} (${month})`,
      ar: `مراجعة الطاقة والمرافق في ${branch} (${month})`,
    },
    body: { en: en.join(" "), ar: ar.join(" ") },
  };
}

// ─── Meter readings (ADR-268) ───

export interface MeterPoint {
  on: string;
  value: Decimal;
}

export interface MeterInterval {
  from: string;
  to: string;
  days: number;
  usage: Decimal;
  perDay: Decimal;
}

const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

/**
 * Use between consecutive readings of one meter, oldest first. A reading
 * below the one before (a new meter, a reset or a typing error) starts
 * again: no interval across it, and its day is reported.
 */
export function meterIntervals(points: readonly MeterPoint[]) {
  const sorted = [...points].sort((a, b) => a.on.localeCompare(b.on));
  const intervals: MeterInterval[] = [];
  const lower: string[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    const days = dayNumber(b.on) - dayNumber(a.on);
    if (b.value.lt(a.value)) {
      lower.push(b.on);
      continue;
    }
    const usage = b.value.minus(a.value);
    intervals.push({ from: a.on, to: b.on, days, usage, perDay: usage.div(days) });
  }
  return { intervals, lower };
}

/** At least this many earlier intervals make a baseline for the latest one. */
export const METER_BASELINE_MIN = 2;
/** The latest interval is compared with at most this many before it. */
export const METER_BASELINE_MAX = 4;

/**
 * Whether the latest interval's use per day jumped (ADR-268): at least
 * `spikePercent` above the average of the intervals before it, beyond the
 * growth in sales per day over the same intervals when sales are known.
 */
export function judgeMeter(input: {
  intervals: readonly MeterInterval[];
  /** Sales per day for each interval, same order; null where unknown. */
  salesPerDay: readonly (Decimal | null)[];
  spikePercent: number;
}) {
  const n = input.intervals.length;
  if (n < METER_BASELINE_MIN + 1) return null;
  const latest = input.intervals[n - 1]!;
  const startAt = Math.max(0, n - 1 - METER_BASELINE_MAX);
  const base = input.intervals.slice(startAt, n - 1);
  const average = avg(base.map((x) => x.perDay));
  if (!average.gt(0)) return null;
  const rise = pct(latest.perDay.minus(average), average);
  const baseSales = input.salesPerDay.slice(startAt, n - 1);
  const latestSales = input.salesPerDay[n - 1] ?? null;
  let salesChange: Decimal | null = null;
  if (latestSales && baseSales.every((s) => s && s.gt(0))) {
    const avgSales = avg(baseSales as Decimal[]);
    salesChange = pct(latestSales.minus(avgSales), avgSales);
  }
  const excused = salesChange && salesChange.gt(0) ? salesChange : new Decimal(0);
  const spike = rise.gte(input.spikePercent) && rise.minus(excused).gte(input.spikePercent);
  return { spike, latest, average, rise, salesChange };
}
