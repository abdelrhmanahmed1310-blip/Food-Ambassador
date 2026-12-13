import { waitingSince } from "./escalate-rules";

/**
 * Open proposals per teammate they were handed to (DECISIONS.md ADR-228):
 * how many, how many are past their agent's reminder hours (ADR-217), and how
 * long the oldest has waited; the busiest first. Those handed to no one are
 * counted apart.
 */
export function workloadOf<K extends string>(
  items: ReadonlyArray<{
    assignedToUserId: string | null;
    agentKind: K;
    createdAt: Date;
    snoozedUntil: Date | null;
  }>,
  hoursByKind: ReadonlyMap<K, number>,
  now: Date,
) {
  const by = new Map<
    string,
    { userId: string; count: number; overdue: number; oldestHours: number }
  >();
  let unassigned = 0;
  for (const p of items) {
    if (!p.assignedToUserId) {
      unassigned += 1;
      continue;
    }
    const waited =
      (now.getTime() - waitingSince(p.createdAt, p.snoozedUntil).getTime()) / 3_600_000;
    const hours = hoursByKind.get(p.agentKind) ?? 0;
    const row = by.get(p.assignedToUserId) ?? {
      userId: p.assignedToUserId,
      count: 0,
      overdue: 0,
      oldestHours: 0,
    };
    row.count += 1;
    if (hours > 0 && waited >= hours) row.overdue += 1;
    row.oldestHours = Math.max(row.oldestHours, Math.max(0, Math.floor(waited)));
    by.set(p.assignedToUserId, row);
  }
  const people = [...by.values()].sort(
    (a, b) =>
      b.count - a.count || b.oldestHours - a.oldestHours || a.userId.localeCompare(b.userId),
  );
  return { people, unassigned };
}
