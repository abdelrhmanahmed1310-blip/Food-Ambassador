/**
 * Security events (DECISIONS.md ADR-328): which auth requests are recorded,
 * and as what. Pure rules.
 */

export const SECURITY_KINDS = [
  "ACCOUNT_CREATED",
  "SIGN_IN",
  "SIGN_IN_FAILED",
  "TWO_FACTOR_FAILED",
  "TWO_FACTOR_SETUP",
  "TWO_FACTOR_DISABLED",
  "PASSWORD_CHANGED",
  "SESSIONS_REVOKED",
] as const;
export type SecurityKind = (typeof SECURITY_KINDS)[number];

/** Failures worth an operator's attention first. */
export const ALERT_KINDS: readonly SecurityKind[] = [
  "SIGN_IN_FAILED",
  "TWO_FACTOR_FAILED",
  "TWO_FACTOR_DISABLED",
];

/**
 * The event for an auth request, or null when it is not recorded. A sign-in
 * that still waits for the second factor is not a sign-in yet.
 */
export function classifyAuthRequest(
  path: string,
  outcome: { failed: boolean; newSession: boolean },
): SecurityKind | null {
  switch (path) {
    case "/sign-up/email":
      return outcome.failed ? null : "ACCOUNT_CREATED";
    case "/sign-in/email":
      return outcome.failed ? "SIGN_IN_FAILED" : outcome.newSession ? "SIGN_IN" : null;
    case "/two-factor/verify-totp":
    case "/two-factor/verify-backup-code":
      return outcome.failed ? "TWO_FACTOR_FAILED" : outcome.newSession ? "SIGN_IN" : null;
    case "/two-factor/enable":
      return outcome.failed ? null : "TWO_FACTOR_SETUP";
    case "/two-factor/disable":
      return outcome.failed ? null : "TWO_FACTOR_DISABLED";
    case "/change-password":
      return outcome.failed ? null : "PASSWORD_CHANGED";
    case "/revoke-sessions":
    case "/revoke-other-sessions":
      return outcome.failed ? null : "SESSIONS_REVOKED";
    default:
      return null;
  }
}

/** Events older than this are removed. */
export const SECURITY_RETENTION_DAYS = 180;
