import { Decimal } from "@/lib/decimal";

/**
 * The labour vs sales agent's rules (DECISIONS.md ADR-178). Pure: worked
 * minutes per local weekday and hour, staffing bands against a sales-per-
 * labour-hour range, and the labour cost share. Every target is entered by
 * the organization; none is preset.
 */

/** ISO weekday (1 Monday) and hour (0–23) of an instant in a time zone. */
export function localSlot(at: Date, timeZone: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const wd = parts.find((p) => p.type === "weekday")!.value;
  const hour = Number(parts.find((p) => p.type === "hour")!.value);
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd) + 1;
  return { weekday, hour };
}

const key = (weekday: number, hour: number) => `${weekday}:${hour}`;

/** Worked minutes per local weekday and hour, from sessions with both a clock-in and a clock-out. */
export function minutesBySlot(
  sessions: ReadonlyArray<{ in: Date | null; out: Date | null }>,
  timeZone: string,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) {
    if (!s.in || !s.out || s.out <= s.in) continue;
    let t = s.in.getTime();
    const end = s.out.getTime();
    while (t < end) {
      // Up to the next half hour, so half-hour time zones fall into the right local hour.
      const next = Math.min(end, (Math.floor(t / 1_800_000) + 1) * 1_800_000);
      const { weekday, hour } = localSlot(new Date(t), timeZone);
      const k = key(weekday, hour);
      out.set(k, (out.get(k) ?? 0) + (next - t) / 60_000);
      t = next;
    }
  }
  return out;
}

export interface StaffingBand {
  weekday: number;
  from: number;
  /** Exclusive end hour. */
  to: number;
  direction: "OVER" | "UNDER";
  /** Averages per hour over the weeks looked at. */
  avgStaff: string;
  avgSales: string;
  suggestedStaff: string;
}

/**
 * Hours whose sales per worked staff-hour fall outside the range, averaged
 * over the weeks looked at: below the minimum is over-staffed, above the
 * maximum under-staffed. Consecutive hours of a weekday in the same direction
 * form one band. The suggested headcount is sales ÷ the middle of the range.
 * Hours with nobody at work are not judged (nothing to compare).
 */
export function staffingBands(input: {
  minutes: ReadonlyMap<string, number>;
  sales: ReadonlyMap<string, Decimal>;
  weeks: number;
  minPerHour: Decimal;
  maxPerHour: Decimal;
}): StaffingBand[] {
  const mid = input.minPerHour.plus(input.maxPerHour).dividedBy(2);
  const hourly: Array<{
    weekday: number;
    hour: number;
    dir: "OVER" | "UNDER";
    staff: Decimal;
    sales: Decimal;
  }> = [];
  for (let weekday = 1; weekday <= 7; weekday++)
    for (let hour = 0; hour < 24; hour++) {
      const minutes = input.minutes.get(key(weekday, hour)) ?? 0;
      if (minutes <= 0) continue;
      const staff = new Decimal(minutes).dividedBy(60).dividedBy(input.weeks);
      const sales = (input.sales.get(key(weekday, hour)) ?? new Decimal(0)).dividedBy(input.weeks);
      const perHour = sales.dividedBy(staff);
      const dir = perHour.lt(input.minPerHour)
        ? "OVER"
        : perHour.gt(input.maxPerHour)
          ? "UNDER"
          : null;
      if (dir) hourly.push({ weekday, hour, dir, staff, sales });
    }
  const bands: StaffingBand[] = [];
  let run: typeof hourly = [];
  const flush = () => {
    if (!run.length) return;
    const n = run.length;
    const staff = run.reduce((a, r) => a.plus(r.staff), new Decimal(0)).dividedBy(n);
    const sales = run.reduce((a, r) => a.plus(r.sales), new Decimal(0)).dividedBy(n);
    bands.push({
      weekday: run[0].weekday,
      from: run[0].hour,
      to: run[n - 1].hour + 1,
      direction: run[0].dir,
      avgStaff: staff.toFixed(1),
      avgSales: sales.toFixed(2),
      suggestedStaff: mid.gt(0) ? sales.dividedBy(mid).toFixed(1) : "0.0",
    });
    run = [];
  };
  for (const h of hourly) {
    const last = run.at(-1);
    if (last && (last.weekday !== h.weekday || last.hour + 1 !== h.hour || last.dir !== h.dir))
      flush();
    run.push(h);
  }
  flush();
  return bands;
}

/** Labour cost as a percent of net sales, one decimal; null without sales. */
export function labourShare(cost: Decimal, sales: Decimal): Decimal | null {
  if (!sales.gt(0)) return null;
  return cost.dividedBy(sales).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
}
