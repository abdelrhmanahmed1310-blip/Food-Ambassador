import { AppError } from "@/server/errors";

/**
 * Retrying a failed scheduled run (DECISIONS.md ADR-213). Pure.
 *
 * A run that failed unexpectedly (a timeout, a lost connection, a conflict
 * with another write) is tried once more after an hour. A run refused for a
 * reason a retry can't change (the person's access, the feature switched
 * off, invalid settings or data) is not.
 */
export const RETRY_AFTER_MINUTES = 60;

export function isRetryable(error: unknown): boolean {
  if (!(error instanceof AppError)) return true;
  return error.code === "INTERNAL" || error.code === "CONFLICT";
}

/** The retry job for a scheduled job's runs, or null: only once, and only for retryable failures. */
export function retryJobFor(
  payload: Record<string, unknown>,
  runs: ReadonlyArray<{ runId: string; status: string; retryable?: boolean }>,
  now: Date,
): { payload: Record<string, unknown>; runAt: Date; dedupeKey: string } | null {
  if (payload.retry === true) return null;
  const failed = runs.find((r) => r.status === "FAILED" && r.retryable);
  if (!failed) return null;
  return {
    payload: { ...payload, retry: true, failedAt: now.toISOString() },
    runAt: new Date(now.getTime() + RETRY_AFTER_MINUTES * 60_000),
    dedupeKey: `agents.retry:${failed.runId}`,
  };
}
