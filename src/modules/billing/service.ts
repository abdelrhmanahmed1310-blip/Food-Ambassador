import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { hasPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { usageLeft } from "@/modules/usage/service";
import type { LimitKey } from "@/modules/usage/rules";
import { limitWindow } from "@/modules/usage/rules";
import { businessDate } from "@/modules/inventory/rules";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import type { NewNotification } from "@/modules/notifications/service";
import { crossedThreshold, overdueWeek, paymentPosition, type StatementLine } from "./rules";

/**
 * The organization's side of billing (DECISIONS.md ADR-147): its plan and
 * its statements, read-only; and the limit warnings sent to its settings
 * managers at 80 % and 100 % of each usage limit (ADR-146).
 */

export async function myBilling(ctx: TenantContext) {
  assertPermission(ctx.grants, "org.settings.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: ctx.organizationId },
      select: {
        billingPlanSince: true,
        billingPlan: { select: { code: true, name: true, currency: true, monthlyFee: true } },
      },
    });
    const statements = await tx.billingStatement.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { month: "desc" },
      take: 24,
      include: {
        payments: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            amount: true,
            paidOn: true,
            method: true,
            reference: true,
            voidedAt: true,
            voidReason: true,
          },
        },
      },
    });
    const today = businessDate(ctx.timeZone);
    return {
      plan: org.billingPlan,
      since: org.billingPlanSince,
      statements: statements.map((s) => ({
        ...s,
        lines: s.lines as unknown as StatementLine[],
        // Paid, balance and status of an issued statement (ADR-166).
        position:
          s.status === "ISSUED"
            ? paymentPosition(
                s.total.toString(),
                s.payments.map((p) => ({
                  amount: p.amount.toString(),
                  voided: p.voidedAt !== null,
                })),
                s.dueOn ? s.dueOn.toISOString().slice(0, 10) : null,
                today,
              )
            : null,
      })),
    };
  });
}

const KEYS: LimitKey[] = ["agentActionsPerMonth", "aiTokensPerMonth", "mcpCallsPerDay"];

/**
 * For the job runner: tell each organization's settings managers once per
 * period when a usage limit passes 80 % and when it is reached.
 */
export async function warnUsageLimits() {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", NOT: { usageLimits: { equals: {} } } },
      select: { id: true, timeZone: true },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    for (const key of KEYS) {
      const u = await usageLeft(o.id, key);
      const at = crossedThreshold(u.used, u.limit);
      if (!at) continue;
      const w = limitWindow(key, businessDate(o.timeZone));
      sent += await withTenantTx(o.id, async (tx) => {
        const users = (await membersWithGrantsInTx(tx, o.id))
          .filter((m) => hasPermission(m.grants, "org.settings.manage"))
          .map((m) => m.userId);
        await notifyInTx(tx, o.id, users, {
          kind: at === 100 ? "USAGE_LIMIT_REACHED" : "USAGE_LIMIT_NEAR",
          params: { limit: key, used: u.used, cap: u.limit ?? 0 },
          link: "/settings/usage",
          dedupeKey: `usage:${key}:${w.from}:${at}`,
        });
        return users.length ? 1 : 0;
      });
    }
  }
  return { sent };
}

// ─── Statement notifications (ADR-167) ───

/** Tell the organization's settings managers about its statement. */
async function notifySettingsManagers(organizationId: string, n: NewNotification) {
  return withTenantTx(organizationId, async (tx) => {
    const users = (await membersWithGrantsInTx(tx, organizationId))
      .filter((m) => hasPermission(m.grants, "org.settings.manage"))
      .map((m) => m.userId);
    return notifyInTx(tx, organizationId, users, { link: "/settings/usage", ...n });
  });
}

/** A statement was issued: what it comes to and when it is due. */
export async function notifyStatementIssued(statementId: string) {
  const s = await withSystemTx((tx) =>
    tx.billingStatement.findUniqueOrThrow({ where: { id: statementId } }),
  );
  return notifySettingsManagers(s.organizationId, {
    kind: "STATEMENT_ISSUED",
    params: {
      month: s.month,
      total: s.total.toFixed(2),
      currency: s.currency,
      due: s.dueOn ? s.dueOn.toISOString().slice(0, 10) : "none",
    },
    entityType: "billing_statement",
    entityId: s.id,
    dedupeKey: `statement-issued:${s.id}`,
  });
}

/** A payment was recorded or voided: what was received and what is still due. */
export async function notifyStatementPayment(paymentId: string) {
  const p = await withSystemTx((tx) =>
    tx.billingPayment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { statement: { include: { payments: true } } },
    }),
  );
  const position = paymentPosition(
    p.statement.total.toString(),
    p.statement.payments.map((x) => ({ amount: x.amount.toString(), voided: x.voidedAt !== null })),
    null,
    "",
  );
  return notifySettingsManagers(p.organizationId, {
    kind: "STATEMENT_PAYMENT",
    params: {
      month: p.statement.month,
      amount: p.amount.toFixed(2),
      currency: p.statement.currency,
      balance: position.balance,
      voided: p.voidedAt ? 1 : 0,
    },
    entityType: "billing_statement",
    entityId: p.statementId,
    dedupeKey: `statement-payment:${p.id}:${p.voidedAt ? "void" : "paid"}`,
  });
}

/**
 * For the job runner: remind settings managers of issued statements still
 * unpaid after their due date — when it passes, then once a week.
 */
export async function remindOverdueStatements(now = new Date()) {
  const rows = await withSystemTx((tx) =>
    tx.billingStatement.findMany({
      where: { status: "ISSUED", dueOn: { not: null }, organization: { status: "ACTIVE" } },
      include: { payments: true, organization: { select: { timeZone: true } } },
    }),
  );
  let sent = 0;
  for (const s of rows) {
    const today = businessDate(s.organization.timeZone, now);
    const due = s.dueOn!.toISOString().slice(0, 10);
    const position = paymentPosition(
      s.total.toString(),
      s.payments.map((x) => ({ amount: x.amount.toString(), voided: x.voidedAt !== null })),
      due,
      today,
    );
    if (!position.overdue) continue;
    sent += await notifySettingsManagers(s.organizationId, {
      kind: "STATEMENT_OVERDUE",
      params: { month: s.month, balance: position.balance, currency: s.currency, due },
      entityType: "billing_statement",
      entityId: s.id,
      dedupeKey: `statement-overdue:${s.id}:${overdueWeek(due, today)}`,
    });
  }
  return { sent };
}
