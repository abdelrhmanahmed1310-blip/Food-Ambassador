import { addDays } from "@/modules/inventory/rules";
import { localDateHour } from "@/modules/jobs/rules";
import { zonedInstant } from "@/modules/pos/pickup-rules";

/**
 * The organization's hours for agent notices (DECISIONS.md ADR-225): from one
 * local hour until another, wrapping past midnight when `from` is later than
 * `until` (22 → 6 is overnight). Both null means any time.
 */
export type NotifyHours = { from: number | null; until: number | null };

export function inNotifyHours(hour: number, h: NotifyHours): boolean {
  if (h.from === null || h.until === null) return true;
  return h.from < h.until ? hour >= h.from && hour < h.until : hour >= h.from || hour < h.until;
}

/** Now, if within the hours; otherwise when they next start, in the organization's time zone. */
export function nextNotifyTime(now: Date, timeZone: string, h: NotifyHours): Date {
  const { date, hour } = localDateHour(now, timeZone);
  if (h.from === null || inNotifyHours(hour, h)) return now;
  const at = (day: string) => zonedInstant(day, `${String(h.from).padStart(2, "0")}:00`, timeZone);
  const today = at(date);
  return today > now ? today : at(addDays(date, 1));
}
