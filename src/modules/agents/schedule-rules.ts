import type { AgentKindCode } from "./rules";

/**
 * Several runs a day (DECISIONS.md ADR-191). Agents whose findings change
 * during the day — replenishment, food safety, waste & expiry — may run at
 * up to three more local hours besides their main one. The daily close
 * checks a finished day and the others look at weeks or months, so they run
 * once. Pure rules here.
 */

export const MULTI_RUN_KINDS = [
  "REPLENISHMENT",
  "FOOD_SAFETY",
  "WASTE_EXPIRY",
  // Through service, as stock runs out (ADR-290).
  "SOLD_OUT",
] as const;
export const MAX_EXTRA_RUN_HOURS = 3;

export const mayRunSeveralTimes = (k: AgentKindCode) =>
  (MULTI_RUN_KINDS as readonly string[]).includes(k);

/** Every hour it runs at, earliest first, each once. */
export function runSlots(runHour: number, extraRunHours: readonly number[]) {
  return [...new Set([runHour, ...extraRunHours])].sort((a, b) => a - b);
}

/** The latest of its hours that has come today, or null before the first. */
export function dueSlot(slots: readonly number[], hour: number): number | null {
  const passed = slots.filter((s) => s <= hour);
  return passed.length ? passed[passed.length - 1] : null;
}

/**
 * The job's dedupe key: the first slot keeps the once-a-day key (so a
 * schedule that gains hours does not run twice that morning); later slots
 * add their hour.
 */
export function runKey(agentId: string, date: string, slots: readonly number[], slot: number) {
  return slot === slots[0]
    ? `agents.run:${agentId}:${date}`
    : `agents.run:${agentId}:${date}:${slot}`;
}
