/**
 * Platform success metrics (DECISIONS.md ADR-329): the definitions, as pure
 * functions, so each number on the page has one meaning that tests hold.
 *
 * - First value: an organization's first business record, whichever comes
 *   first of its first stock posting, its first sale (POS order or posted
 *   sales import).
 * - Activated: first value within ACTIVATION_DAYS of the organization's
 *   creation.
 * - Active in a month: at least one recorded change (audit trail) or metered
 *   use in that month.
 * - Retention: of the organizations created in a month, the share active in
 *   each later month.
 */

export const ACTIVATION_DAYS = 30;
const DAY = 86_400_000;

/** "YYYY-MM" of a date, in UTC. */
export const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** The last `count` months ending with the month of `now`, oldest first. */
export function lastMonths(now: Date, count: number): string[] {
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--)
    out.push(monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  return out;
}

/** Months from `from` to `to` ("YYYY-MM"), 0 when the same month. */
export function monthsBetween(from: string, to: string) {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/** The earliest of several dates, or null. */
export function earliest(...dates: Array<Date | null | undefined>): Date | null {
  const real = dates.filter((d): d is Date => d instanceof Date);
  return real.length ? new Date(Math.min(...real.map((d) => d.getTime()))) : null;
}

/** Whole days from creation to first value, or null when there is none yet. */
export function daysToFirstValue(createdAt: Date, firstValue: Date | null) {
  return firstValue
    ? Math.max(0, Math.floor((firstValue.getTime() - createdAt.getTime()) / DAY))
    : null;
}

/**
 * Activation of one organization: activated, not yet (still inside its
 * window), or not activated (the window passed without first value).
 */
export function activation(createdAt: Date, firstValue: Date | null, now: Date) {
  const days = daysToFirstValue(createdAt, firstValue);
  if (days !== null && days <= ACTIVATION_DAYS) return "ACTIVATED" as const;
  if (now.getTime() - createdAt.getTime() <= ACTIVATION_DAYS * DAY) return "PENDING" as const;
  return "NOT_ACTIVATED" as const;
}

/** The middle value, or null for none. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Cohort retention: for each creation month, its size and the share active
 * in each later month up to `now` (month +1, +2, …), as whole percents.
 */
export function cohorts(
  orgs: Array<{ id: string; createdAt: Date }>,
  activeMonths: Map<string, Set<string>>,
  months: string[],
) {
  const current = months.at(-1)!;
  return months.map((month) => {
    const members = orgs.filter((o) => monthKey(o.createdAt) === month);
    const later = monthsBetween(month, current);
    return {
      month,
      size: members.length,
      retained: Array.from({ length: later }, (_, i) => {
        const m = months[months.indexOf(month) + i + 1];
        const active = members.filter((o) => activeMonths.get(o.id)?.has(m)).length;
        return members.length ? Math.round((active / members.length) * 100) : null;
      }),
    };
  });
}
