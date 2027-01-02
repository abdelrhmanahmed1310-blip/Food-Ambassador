import "server-only";
import { Decimal } from "@/lib/decimal";
import type { PlatformOperator } from "@/modules/billing/platform";
import { withSystemTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import {
  activation,
  cohorts,
  daysToFirstValue,
  earliest,
  lastMonths,
  median,
  monthKey,
} from "./metrics-rules";

/**
 * Platform success metrics for the operator (DECISIONS.md ADR-329):
 * sign-ups, activation and time to first value, monthly active
 * organizations and cohort retention, recurring fees and what was billed,
 * and AI use per customer. Computed from records, with the definitions in
 * metrics-rules.ts; nothing is estimated.
 */

const MONTHS = 12;

export async function platformMetrics(op: PlatformOperator, now = new Date()) {
  if (!op) throw forbidden();
  const months = lastMonths(now, MONTHS);
  const since = new Date(`${months[0]}-01T00:00:00Z`);

  const data = await withSystemTx(async (tx) => {
    const orgs = await tx.organization.findMany({
      select: {
        id: true,
        name: true,
        createdAt: true,
        status: true,
        billingPlan: { select: { monthlyFee: true, currency: true, archivedAt: true } },
      },
    });
    const stock = await tx.inventoryLedgerEntry.groupBy({
      by: ["organizationId"],
      _min: { postedAt: true },
    });
    const pos = await tx.posOrder.groupBy({ by: ["organizationId"], _min: { createdAt: true } });
    const imports = await tx.salesImport.groupBy({
      by: ["organizationId"],
      where: { status: "POSTED" },
      _min: { postedAt: true },
    });
    const approved = await tx.agentProposal.groupBy({
      by: ["organizationId"],
      where: { status: "APPROVED" },
      _min: { decidedAt: true },
    });
    // Active months: any recorded change or metered use.
    const audit = await tx.$queryRaw<Array<{ organization_id: string; m: string }>>`
      SELECT organization_id, to_char(date_trunc('month', occurred_at), 'YYYY-MM') AS m
      FROM audit_events WHERE occurred_at >= ${since} GROUP BY 1, 2`;
    const used = await tx.$queryRaw<Array<{ organization_id: string; m: string }>>`
      SELECT organization_id, to_char(date_trunc('month', day), 'YYYY-MM') AS m
      FROM usage_daily WHERE day >= ${since} AND quantity > 0 GROUP BY 1, 2`;
    const tokens = await tx.$queryRaw<Array<{ organization_id: string; m: string; q: bigint }>>`
      SELECT organization_id, to_char(date_trunc('month', day), 'YYYY-MM') AS m, SUM(quantity)::bigint AS q
      FROM usage_daily WHERE day >= ${since} AND metric IN ('ai.input_tokens', 'ai.output_tokens') GROUP BY 1, 2`;
    const billed = await tx.billingStatement.groupBy({
      by: ["month", "currency"],
      where: { status: "ISSUED", month: { gte: months[0] } },
      _sum: { total: true },
    });
    return { orgs, stock, pos, imports, approved, audit, used, tokens, billed };
  });

  const minOf = <T extends { organizationId: string }>(
    rows: T[],
    id: string,
    pick: (r: T) => Date | null | undefined,
  ) => pick(rows.find((r) => r.organizationId === id) ?? ({} as T)) ?? null;

  const active = new Map<string, Set<string>>();
  for (const r of [...data.audit, ...data.used]) {
    if (!active.has(r.organization_id)) active.set(r.organization_id, new Set());
    active.get(r.organization_id)!.add(r.m);
  }

  const perOrg = data.orgs.map((o) => {
    const firstStock = minOf(data.stock, o.id, (r) => r._min?.postedAt);
    const firstSale = earliest(
      minOf(data.pos, o.id, (r) => r._min?.createdAt),
      minOf(data.imports, o.id, (r) => r._min?.postedAt),
    );
    const firstValue = earliest(firstStock, firstSale);
    return {
      id: o.id,
      name: o.name,
      createdAt: o.createdAt,
      firstStock,
      firstSale,
      firstApproval: minOf(data.approved, o.id, (r) => r._min?.decidedAt),
      firstValue,
      days: daysToFirstValue(o.createdAt, firstValue),
      activation: activation(o.createdAt, firstValue, now),
    };
  });

  // Recurring fees: current plan assignments of active organizations, per currency.
  const mrr = new Map<string, Decimal>();
  let onPlan = 0;
  for (const o of data.orgs) {
    if (o.status !== "ACTIVE" || !o.billingPlan) continue;
    onPlan++;
    mrr.set(
      o.billingPlan.currency,
      (mrr.get(o.billingPlan.currency) ?? new Decimal(0)).plus(o.billingPlan.monthlyFee.toString()),
    );
  }

  const thisMonth = months.at(-1)!;
  const activeIn = (m: string) => [...active.values()].filter((s) => s.has(m)).length;
  const signups = (m: string) => data.orgs.filter((o) => monthKey(o.createdAt) === m).length;
  const decided = perOrg.filter((o) => o.activation !== "PENDING");

  return {
    now,
    months,
    byMonth: months.map((m) => ({
      month: m,
      signups: signups(m),
      active: activeIn(m),
      tokens: data.tokens.filter((t) => t.m === m).reduce((a, t) => a + Number(t.q), 0),
      billed: data.billed
        .filter((b) => b.month === m)
        .map((b) => ({
          currency: b.currency,
          amount: new Decimal((b._sum.total ?? 0).toString()),
        })),
    })),
    activation: {
      activated: perOrg.filter((o) => o.activation === "ACTIVATED").length,
      notActivated: perOrg.filter((o) => o.activation === "NOT_ACTIVATED").length,
      pending: perOrg.filter((o) => o.activation === "PENDING").length,
      // Of organizations whose window has passed, the share that activated.
      rate: decided.length
        ? Math.round(
            (decided.filter((o) => o.activation === "ACTIVATED").length / decided.length) * 100,
          )
        : null,
      medianDays: median(perOrg.map((o) => o.days).filter((d): d is number => d !== null)),
      funnel: {
        created: perOrg.length,
        firstStock: perOrg.filter((o) => o.firstStock).length,
        firstSale: perOrg.filter((o) => o.firstSale).length,
        firstApproval: perOrg.filter((o) => o.firstApproval).length,
        onPlan,
      },
    },
    cohorts: cohorts(data.orgs, active, months.slice(-6)),
    mrr: [...mrr.entries()].map(([currency, amount]) => ({ currency, amount })),
    aiPerCustomer: (() => {
      const act = activeIn(thisMonth);
      const t = data.tokens.filter((x) => x.m === thisMonth).reduce((a, x) => a + Number(x.q), 0);
      return act ? Math.round(t / act) : null;
    })(),
    slowest: perOrg
      .filter((o) => o.activation === "NOT_ACTIVATED")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, 10)
      .map((o) => ({ name: o.name, createdAt: o.createdAt })),
  };
}
