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
