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

export type UtilitiesFlag = "SHARE_HIGH" | "RISE" | "OVER_BUDGET" | "NOT_RECORDED";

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
  utilities: string;
  flags: readonly UtilitiesFlag[];
  share: string | null;
  rise: string | null;
  budget: string | null;
}) {
  const en: string[] = [];
  const ar: string[] = [];
  const { branch, month, currency, utilities } = input;
  en.push(`Utilities at ${branch} in ${month}: ${utilities} ${currency}.`);
  ar.push(`المرافق في ${branch} خلال ${month}: ${utilities} ${currency}.`);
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
