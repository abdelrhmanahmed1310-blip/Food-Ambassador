import { Decimal } from "@/lib/decimal";

/**
 * Rules of the draft roster (DECISIONS.md ADR-296). Pure: the labour vs
 * sales agent reads a recent week's shifts and the sales of the same
 * weekdays; these rules forecast each day, work out the staff-hours it
 * needs, and trim the pattern's shifts to fit.
 */

export interface PatternShift {
  employeeId: string;
  employee: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  templateId: string | null;
}

/** Paid hours of a shift: end − start (past midnight when earlier) − break. */
export function shiftHours(s: Pick<PatternShift, "startTime" | "endTime" | "breakMinutes">) {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let mins = m(s.endTime) - m(s.startTime);
  if (mins <= 0) mins += 24 * 60;
  return Math.max(mins - s.breakMinutes, 0) / 60;
}

/** The staff-hours a day's forecast sales need at the target sales per staff-hour, to the half hour. */
export function neededHours(forecast: Decimal, perHour: Decimal) {
  if (!perHour.gt(0)) return 0;
  return forecast.dividedBy(perHour).times(2).ceil().dividedBy(2).toNumber();
}

/**
 * Keep the pattern's shifts; where they give more hours than needed, drop the
 * latest-starting first while what is left still covers the need. Where they
 * give fewer, all are kept and the gap is for the manager to fill.
 */
export function planDay(shifts: readonly PatternShift[], needed: number) {
  const kept = [...shifts].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const dropped: PatternShift[] = [];
  const total = (xs: readonly PatternShift[]) => xs.reduce((a, s) => a + shiftHours(s), 0);
  for (let i = kept.length - 1; i >= 0; i--) {
    const without = total(kept) - shiftHours(kept[i]!);
    if (without >= needed && kept.length > 1) dropped.unshift(...kept.splice(i, 1));
  }
  const planned = total(kept);
  return {
    kept,
    dropped,
    plannedHours: Math.round(planned * 100) / 100,
    gapHours: Math.max(Math.round((needed - planned) * 2) / 2, 0),
  };
}
