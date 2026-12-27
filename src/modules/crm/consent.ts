import "server-only";
import { toCsv } from "@/lib/csv";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";

/**
 * Consent records (DECISIONS.md ADR-318): every time a guest's marketing
 * consent is given or withdrawn, when, how and by whom — the evidence behind
 * pos_customers.marketing_consent, which campaigns keep using. Append-only
 * (the database refuses changes) and free of personal data, so the history
 * outlives an erasure.
 */

export type ConsentMethod = "TILL" | "STAFF_ENTRY" | "IMPORT" | "UNSUBSCRIBE_LINK" | "ERASURE";

/** Record a change of marketing consent; call only when it changes. */
export async function recordConsentInTx(
  tx: Tx,
  r: {
    organizationId: string;
    customerId: string;
    granted: boolean;
    method: ConsentMethod;
    userId: string | null;
  },
) {
  await tx.consentRecord.create({
    data: {
      organizationId: r.organizationId,
      customerId: r.customerId,
      purpose: "MARKETING",
      granted: r.granted,
      method: r.method,
      recordedByUserId: r.userId,
    },
  });
}

const canView = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "customers.view") || hasPermission(ctx.grants, "customers.manage");

/** A guest's consent history, newest first, with who recorded each change. */
export async function customerConsentHistory(ctx: TenantContext, customerId: string) {
  if (!canView(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const rows = await tx.consentRecord.findMany({
      where: { organizationId: ctx.organizationId, customerId },
      orderBy: { recordedAt: "desc" },
      take: 100,
    });
    const users = await tx.user.findMany({
      where: { id: { in: rows.flatMap((r) => (r.recordedByUserId ? [r.recordedByUserId] : [])) } },
      select: { id: true, name: true },
    });
    return rows.map((r) => ({
      ...r,
      recordedBy: users.find((u) => u.id === r.recordedByUserId)?.name ?? null,
    }));
  });
}

/** The consent register for a period: counts by method and outcome, for a privacy review. */
export async function consentRegister(ctx: TenantContext, from: Date, to: Date) {
  assertPermission(ctx.grants, "customers.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const [byMethod, consenting] = await Promise.all([
      tx.consentRecord.groupBy({
        by: ["method", "granted"],
        where: { organizationId: ctx.organizationId, recordedAt: { gte: from, lt: to } },
        _count: { _all: true },
      }),
      tx.posCustomer.count({
        where: { organizationId: ctx.organizationId, marketingConsent: true, erasedAt: null },
      }),
    ]);
    return {
      consenting,
      rows: byMethod.map((r) => ({ method: r.method, granted: r.granted, count: r._count._all })),
    };
  });
}

/** Every consent record of a period as CSV: guest reference, never name or phone. */
export async function consentRegisterCsv(ctx: TenantContext, from: Date, to: Date) {
  assertPermission(ctx.grants, "customers.manage");
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.consentRecord.findMany({
      where: { organizationId: ctx.organizationId, recordedAt: { gte: from, lt: to } },
      orderBy: { recordedAt: "asc" },
      take: 50_000,
    }),
  );
  return toCsv(
    ["recorded_at", "customer_id", "purpose", "granted", "method", "recorded_by_user_id"],
    rows.map((r) => [
      r.recordedAt.toISOString(),
      r.customerId,
      r.purpose,
      r.granted ? "yes" : "no",
      r.method,
      r.recordedByUserId ?? "",
    ]),
  );
}
