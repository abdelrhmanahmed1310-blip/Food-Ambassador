import "server-only";
import { withSystemTx } from "@/server/db/transactions";
import { logger } from "@/server/logger";
import { SECURITY_RETENTION_DAYS, type SecurityKind } from "./security-rules";

/**
 * Records an account security event (ADR-328). Never fails the request that
 * caused it: a problem is logged and the sign-in goes on.
 */
export async function recordSecurityEvent(e: {
  kind: SecurityKind;
  userId?: string | null;
  email?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}) {
  try {
    await withSystemTx((tx) =>
      tx.securityEvent.create({
        data: {
          kind: e.kind,
          userId: e.userId ?? null,
          // The address only when no user matched, so a failed attempt can be traced.
          email: e.userId ? null : (e.email?.trim().toLowerCase().slice(0, 254) ?? null),
          ip: e.ip && e.ip !== "unknown" ? e.ip.slice(0, 64) : null,
          userAgent: e.userAgent?.slice(0, 200) ?? null,
        },
      }),
    );
  } catch (error) {
    logger.warn("security_event.not_recorded", { kind: e.kind, error: String(error) });
  }
}

/** Daily: remove events past their retention. */
export async function purgeSecurityEvents(now = new Date()) {
  const before = new Date(now.getTime() - SECURITY_RETENTION_DAYS * 86_400_000);
  const r = await withSystemTx((tx) =>
    tx.securityEvent.deleteMany({ where: { occurredAt: { lt: before } } }),
  );
  return { purged: r.count };
}
