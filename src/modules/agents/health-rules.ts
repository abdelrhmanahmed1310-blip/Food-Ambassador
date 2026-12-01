import { addDays } from "@/modules/inventory/rules";
import { isoWeekday } from "./digest-rules";

/**
 * Agent health (DECISIONS.md ADR-183). Pure: what is wrong with a switched-on
 * agent, from its runs and schedule. NO_ACCESS is decided by the service
 * (it needs the person's current access) and passed in.
 */

export type HealthIssue = "FAILING" | "NO_ACCESS" | "NOT_RUNNING";

/** Hours after its scheduled slot an agent may take before it counts as not running. */
export const GRACE_HOURS = 2;

/**
 * The most recent scheduled slot whose time plus `graceHours` has passed, as
 * a local date: the latest of its weekdays at its run hour, looking back a
 * week. Today counts only once its hour and the grace are over.
 */
export function lastSlot(
  runDays: readonly number[],
  runHour: number,
  local: { date: string; hour: number },
  graceHours = 0,
): string | null {
  for (let back = 0; back <= 7; back++) {
    const day = addDays(local.date, -back);
    if (!runDays.includes(isoWeekday(day))) continue;
    if (back === 0 && local.hour < runHour + graceHours) continue;
    return day;
  }
  return null;
}

/**
 * The most recent scheduled slot (local date and hour) whose time plus
 * `graceHours` has passed, over all its hours (ADR-191), looking back a week.
 */
export function lastSlotAt(
  runDays: readonly number[],
  hours: readonly number[],
  local: { date: string; hour: number },
  graceHours = 0,
): { date: string; hour: number } | null {
  const latestFirst = [...new Set(hours)].sort((a, b) => b - a);
  for (let back = 0; back <= 7; back++) {
    const day = addDays(local.date, -back);
    if (!runDays.includes(isoWeekday(day))) continue;
    for (const hour of latestFirst) {
      if (back === 0 && local.hour < hour + graceHours) continue;
      return { date: day, hour };
    }
  }
  return null;
}

export function healthIssues(input: {
  enabled: boolean;
  noAccess: boolean;
  /** Statuses of its latest runs, newest first. */
  recent: readonly string[];
  /** Local date of its latest run that started (any status), if any. */
  lastRunDay: string | null;
  runDays: readonly number[];
  runHour: number;
  /** Its extra hours (ADR-191); with them, each hour's run is checked, not only the day's. */
  extraRunHours?: readonly number[];
  /** Local hour of its latest run that started, with lastRunDay. */
  lastRunHour?: number | null;
  local: { date: string; hour: number };
  /** The agent was switched on (local date), so a fresh agent is not "not running". */
  enabledSince: string | null;
}): HealthIssue[] {
  if (!input.enabled) return [];
  const issues: HealthIssue[] = [];
  if (input.recent.length >= 2 && input.recent[0] === "FAILED" && input.recent[1] === "FAILED")
    issues.push("FAILING");
  if (input.noAccess) issues.push("NO_ACCESS");
  // The latest slot whose grace is over; an earlier missed slot is not hidden by today's.
  const extra = input.extraRunHours ?? [];
  if (extra.length === 0) {
    const slot = lastSlot(input.runDays, input.runHour, input.local, GRACE_HOURS);
    const due = slot !== null && (input.enabledSince === null || slot >= input.enabledSince);
    if (due && (input.lastRunDay === null || input.lastRunDay < slot)) issues.push("NOT_RUNNING");
    return issues;
  }
  // Several runs a day (ADR-191): the latest hour must have its run.
  const slot = lastSlotAt(input.runDays, [input.runHour, ...extra], input.local, GRACE_HOURS);
  const due = slot !== null && (input.enabledSince === null || slot.date >= input.enabledSince);
  const ranSince =
    input.lastRunDay !== null &&
    (input.lastRunDay > (slot?.date ?? "") ||
      (input.lastRunDay === slot?.date && (input.lastRunHour ?? -1) >= slot.hour));
  if (due && !ranSince) issues.push("NOT_RUNNING");
  return issues;
}
