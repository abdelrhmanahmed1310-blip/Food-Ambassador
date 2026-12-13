/**
 * Proposals left waiting (DECISIONS.md ADR-217). Pure. After `hours` the
 * people who could decide a proposal are told (stage 1); after twice that,
 * settings managers too (stage 2). 0 hours: never.
 */
export function escalationStage(hours: number, createdAt: Date, now: Date): 0 | 1 | 2 {
  if (hours <= 0) return 0;
  const waited = (now.getTime() - createdAt.getTime()) / 3_600_000;
  if (waited >= 2 * hours) return 2;
  if (waited >= hours) return 1;
  return 0;
}

/** Open proposals made before this are closed as expired (ADR-218); null when `days` is 0. */
export function expiryCutoff(days: number, now: Date): Date | null {
  return days > 0 ? new Date(now.getTime() - days * 86_400_000) : null;
}

/**
 * When a proposal started waiting, for reminders and closing (ADR-221): when it
 * was made, or when its snooze ends if later (in the future while snoozed).
 */
export function waitingSince(createdAt: Date, snoozedUntil: Date | null): Date {
  return snoozedUntil && snoozedUntil > createdAt ? snoozedUntil : createdAt;
}

/**
 * Waiting proposals past their agent's reminder hours (ADR-223), per agent:
 * how many, the hours, and how long the oldest has waited; longest first.
 * Agents whose reminders are off (0 hours) are left out.
 */
export function overdueByAgent<K extends string>(
  items: ReadonlyArray<{ agentKind: K; createdAt: Date; snoozedUntil: Date | null }>,
  hoursByKind: ReadonlyMap<K, number>,
  now: Date,
) {
  const by = new Map<K, { agent: K; count: number; hours: number; oldestHours: number }>();
  for (const p of items) {
    const hours = hoursByKind.get(p.agentKind) ?? 0;
    if (hours <= 0) continue;
    const waited =
      (now.getTime() - waitingSince(p.createdAt, p.snoozedUntil).getTime()) / 3_600_000;
    if (waited < hours) continue;
    const row = by.get(p.agentKind) ?? { agent: p.agentKind, count: 0, hours, oldestHours: 0 };
    row.count += 1;
    row.oldestHours = Math.max(row.oldestHours, Math.floor(waited));
    by.set(p.agentKind, row);
  }
  return [...by.values()].sort(
    (a, b) => b.oldestHours - a.oldestHours || a.agent.localeCompare(b.agent),
  );
}
