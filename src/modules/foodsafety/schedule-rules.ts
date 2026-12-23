import { z } from "zod";
import { uuidSchema } from "@/modules/shared/schemas";

/**
 * Checklists by shift (DECISIONS.md ADR-303). A schedule says when a
 * checklist is due at a branch: the shift, a local due time and the weekdays,
 * and optionally which role does it. A day's status comes from the runs of
 * that checklist at that branch on that local date.
 */
export const SHIFTS = ["OPENING", "MIDDAY", "CLOSING", "OTHER"] as const;
export type Shift = (typeof SHIFTS)[number];

/** ISO weekdays, Monday 1 … Sunday 7. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export const daysMask = (days: readonly number[]) =>
  [...new Set(days)].reduce((m, d) => m | (1 << (d - 1)), 0);
export const daysOf = (mask: number) => WEEKDAYS.filter((d) => mask & (1 << (d - 1)));

/** ISO weekday of a calendar date (YYYY-MM-DD). */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export const isScheduledOn = (mask: number, date: string) =>
  (mask & (1 << (isoWeekday(date) - 1))) !== 0;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const scheduleSchema = z.object({
  templateId: uuidSchema,
  branchId: uuidSchema,
  shift: z.enum(SHIFTS, { error: "invalidOption" }),
  dueTime: z.string().trim().regex(TIME, { error: "invalidTime" }),
  days: z
    .array(z.coerce.number().int().min(1).max(7))
    .min(1, { error: "pickADay" })
    .transform(daysMask),
  roleKey: z
    .string()
    .trim()
    .max(64)
    .optional()
    .transform((v) => (v ? v : undefined)),
});

/** The local date and time (HH:MM) of an instant in a time zone. */
export function localDateTime(instant: Date, timeZone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export type DayStatus = "DONE" | "DONE_LATE" | "DUE" | "OVERDUE" | "MISSED";

/**
 * A scheduled day's status. `done` are the local times (HH:MM) of the runs on
 * that date; the earliest counts. Before the due time it is DUE; after it,
 * OVERDUE for the rest of the day, and MISSED once the day is over.
 */
export function dayStatus(
  dueTime: string,
  date: string,
  now: { date: string; time: string },
  done: readonly string[],
): DayStatus {
  const first = [...done].sort()[0];
  if (first !== undefined) return first <= dueTime ? "DONE" : "DONE_LATE";
  if (date < now.date) return "MISSED";
  return now.time <= dueTime ? "DUE" : "OVERDUE";
}
