import "server-only";
import { Decimal } from "@/lib/decimal";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { METER_HISTORY_DAYS } from "@/modules/finance/meters";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import type { Finding, UtilitiesSettings } from "./rules";
import {
  judgeMeter,
  judgeUtilities,
  METER_BASELINE_MAX,
  METER_BASELINE_MIN,
  meterIntervals,
  monthEnd,
  monthsBack,
  utilitiesFollowUp,
  type MeterPoint,
  type MonthFigures,
  type UtilitiesFlag,
} from "./utilities-rules";

/**
 * The energy & utilities agent (DECISIONS.md ADR-262). For the last full
 * month, per branch the person sees expenses for: posted utility expenses
 * (expense categories in the UTILITIES group) against POS net sales, in the
 * branch's currency — a share above the agent's limit, a rise against the
 * three months before that sales do not explain, more than the month's
 * utilities budget, or sales with no utilities recorded. One follow-up per
 * branch to review energy use, keyed to the branch so it is not proposed
 * again while it is open. It changes no record.
 */

export function canRunUtilities(ctx: TenantContext) {
  return (
    holdsAnyGrant(ctx.grants, "expenses.view") &&
    (holdsAnyGrant(ctx.grants, "pos.view") || holdsAnyGrant(ctx.grants, "pos.manage"))
  );
}

/** The months before the one checked that make the baseline. */
const BASELINE_MONTHS = 3;

const dec = (v: unknown) => new Decimal(v == null ? "0" : String(v));
const at = (day: string) => new Date(`${day}T00:00:00Z`);

export async function runUtilities(
  ctx: TenantContext,
  settings: UtilitiesSettings,
  count: () => void,
  now = new Date(),
) {
  const org = ctx.organizationId;
  const { month, before } = monthsBack(businessDate(ctx.timeZone, now), BASELINE_MONTHS);
  const months = [month, ...before];
  const from = `${months[months.length - 1]}-01`;
  const until = monthEnd(month);
  const scope = accessibleScope(ctx.grants, "expenses.view");
  const branchWhere = scope.all ? {} : { id: { in: scope.branchIds } };

  const { branches, categories, expenses, budgets } = await withTenantTx(org, async (tx) => ({
    branches: await tx.branch.findMany({
      where: { organizationId: org, archivedAt: null, ...branchWhere },
      select: { id: true, code: true, company: { select: { currency: true } } },
      orderBy: { code: "asc" },
    }),
    categories: await tx.expenseCategory.count({
      where: { organizationId: org, group: "UTILITIES", archivedAt: null },
    }),
    expenses: await tx.expense.findMany({
      where: {
        organizationId: org,
        status: "POSTED",
        category: { group: "UTILITIES" },
        expenseDate: { gte: at(from), lt: at(until) },
        ...(scope.all ? {} : { branchId: { in: scope.branchIds } }),
      },
      select: { branchId: true, expenseDate: true, netAmount: true, currency: true },
    }),
    budgets: await tx.branchBudget.findMany({
      where: {
        organizationId: org,
        line: "UTILITIES",
        month: at(`${month}-01`),
        ...(scope.all ? {} : { branchId: { in: scope.branchIds } }),
      },
      select: { branchId: true, amount: true, currency: true },
    }),
  }));
  count();

  // POS net sales per branch and month.
  const sales = new Map<string, Decimal>();
  for (const mo of months) {
    const rows = await withTenantTx(org, (tx) =>
      tx.posOrder.groupBy({
        by: ["branchId"],
        where: {
          organizationId: org,
          status: "PAID",
          businessDate: { gte: at(`${mo}-01`), lt: at(monthEnd(mo)) },
          ...(scope.all ? {} : { branchId: { in: scope.branchIds } }),
        },
        _sum: { netAmount: true },
      }),
    );
    count();
    for (const r of rows) sales.set(`${r.branchId}|${mo}`, dec(r._sum.netAmount));
  }

  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  if (categories === 0)
    findings.push({
      severity: "INFO",
      code: "UTILITIES_NO_CATEGORY",
      params: {},
      link: "finance/expenses",
    });

  const notRecorded: string[] = [];
  const monthly = new Map<
    string,
    {
      flags: UtilitiesFlag[];
      utilities: string;
      currency: string;
      share: string | null;
      rise: string | null;
      budget: string | null;
    }
  >();
  let checked = 0;
  for (const b of branches) {
    const currency = b.company.currency;
    const figures = (mo: string): MonthFigures => ({
      utilities: expenses
        .filter(
          (e) =>
            e.branchId === b.id &&
            e.currency === currency &&
            e.expenseDate.toISOString().slice(0, 7) === mo,
        )
        .reduce((a, e) => a.plus(dec(e.netAmount)), new Decimal(0)),
      sales: sales.get(`${b.id}|${mo}`) ?? new Decimal(0),
    });
    const current = figures(month);
    if (current.utilities.isZero() && current.sales.isZero()) continue;
    checked += 1;
    const budgetRow = budgets.find((x) => x.branchId === b.id && x.currency === currency);
    const r = judgeUtilities({
      month: current,
      before: before.map(figures),
      budget: budgetRow ? dec(budgetRow.amount) : null,
      maxSharePercent: settings.maxSharePercent,
      risePercent: settings.risePercent,
    });
    if (r.flags.includes("NOT_RECORDED")) {
      notRecorded.push(b.code);
      continue;
    }
    const utilities = current.utilities.toFixed(2);
    const link = `finance/expenses?branch=${b.id}`;
    if (r.flags.includes("SHARE_HIGH") && r.share)
      findings.push({
        severity: "WARNING",
        code: "UTILITIES_SHARE_HIGH",
        params: {
          branch: b.code,
          month,
          share: r.share.toFixed(1),
          max: String(settings.maxSharePercent),
          utilities,
          sales: current.sales.toFixed(2),
          currency,
        },
        link,
        branchId: b.id,
      });
    if (r.flags.includes("RISE") && r.rise && r.average)
      findings.push({
        severity: "WARNING",
        code: "UTILITIES_RISE",
        params: {
          branch: b.code,
          month,
          rise: r.rise.toFixed(0),
          salesChange: (r.salesChange ?? new Decimal(0)).toFixed(0),
          utilities,
          average: r.average.toFixed(2),
          currency,
        },
        link,
        branchId: b.id,
      });
    if (r.flags.includes("OVER_BUDGET") && budgetRow)
      findings.push({
        severity: "WARNING",
        code: "UTILITIES_OVER_BUDGET",
        params: {
          branch: b.code,
          month,
          utilities,
          budget: dec(budgetRow.amount).toFixed(2),
          currency,
        },
        link: "finance/budgets",
        branchId: b.id,
      });
    if (r.flags.length)
      monthly.set(b.id, {
        flags: r.flags,
        utilities,
        currency,
        share: r.share?.toFixed(1) ?? null,
        rise: r.rise?.toFixed(0) ?? null,
        budget: budgetRow ? dec(budgetRow.amount).toFixed(2) : null,
      });
  }
  if (notRecorded.length)
    findings.push({
      severity: "INFO",
      code: "UTILITIES_NOT_RECORDED",
      params: { count: notRecorded.length, month, examples: notRecorded.slice(0, 5).join(", ") },
      link: "finance/expenses",
    });

  // Meter readings (ADR-268): a jump in use per day between the latest readings.
  const spikes = new Map<string, Array<{ meter: string; rise: string }>>();
  let meters = 0;
  if (settings.meterSpikePercent > 0) {
    const since = addDays(businessDate(ctx.timeZone, now), -METER_HISTORY_DAYS);
    const readings = await withTenantTx(org, (tx) =>
      tx.utilityMeterReading.findMany({
        where: {
          organizationId: org,
          readOn: { gte: at(since) },
          ...(scope.all ? {} : { branchId: { in: scope.branchIds } }),
        },
        select: { branchId: true, meter: true, readOn: true, reading: true },
      }),
    );
    count();
    const byMeter = new Map<string, MeterPoint[]>();
    for (const r of readings) {
      const k = `${r.branchId}|${r.meter}`;
      byMeter.set(k, [
        ...(byMeter.get(k) ?? []),
        { on: r.readOn.toISOString().slice(0, 10), value: dec(r.reading) },
      ]);
    }
    const codeOf = new Map(branches.map((b) => [b.id, b.code]));
    for (const [k, points] of byMeter) {
      const [branchId, meter] = k.split("|") as [string, string];
      const code = codeOf.get(branchId);
      if (!code) continue;
      meters += 1;
      const { intervals, lower } = meterIntervals(points);
      for (const on of lower)
        findings.push({
          severity: "INFO",
          code: "METER_READING_LOWER",
          params: { branch: code, meter, on },
          link: `finance/meters?branch=${branchId}`,
          branchId,
        });
      const recent = intervals.slice(-(METER_BASELINE_MAX + 1));
      if (recent.length < METER_BASELINE_MIN + 1) continue;
      // POS net sales per day over each interval (after its first reading, up to its last).
      const salesPerDay: Array<Decimal | null> = [];
      for (const iv of recent) {
        const agg = await withTenantTx(org, (tx) =>
          tx.posOrder.aggregate({
            where: {
              organizationId: org,
              branchId,
              status: "PAID",
              businessDate: { gt: at(iv.from), lte: at(iv.to) },
            },
            _sum: { netAmount: true },
          }),
        );
        count();
        const net = dec(agg._sum.netAmount);
        salesPerDay.push(net.gt(0) ? net.div(iv.days) : null);
      }
      const j = judgeMeter({
        intervals: recent,
        salesPerDay,
        spikePercent: settings.meterSpikePercent,
      });
      if (!j?.spike) continue;
      findings.push({
        severity: "WARNING",
        code: "METER_SPIKE",
        params: {
          branch: code,
          meter,
          from: j.latest.from,
          to: j.latest.to,
          perDay: j.latest.perDay.toFixed(1),
          average: j.average.toFixed(1),
          rise: j.rise.toFixed(0),
          salesChange: j.salesChange ? j.salesChange.toFixed(0) : "—",
        },
        link: `finance/meters?branch=${branchId}`,
        branchId,
      });
      spikes.set(branchId, [...(spikes.get(branchId) ?? []), { meter, rise: j.rise.toFixed(0) }]);
    }
  }

  // One follow-up per branch with anything to review.
  for (const b of branches) {
    const m = monthly.get(b.id);
    const sp = spikes.get(b.id) ?? [];
    if (!m && !sp.length) continue;
    const flags = [...(m?.flags ?? []), ...(sp.length ? (["METER_SPIKE"] as const) : [])];
    proposals.push({
      kind: "FOLLOW_UP",
      title: `${b.code} · ${month} · ${flags.join(", ")}`.slice(0, 200),
      detail: {
        agentKind: "UTILITIES",
        branchId: b.id,
        month,
        nextStep: {
          kind: "CHECK",
          ...utilitiesFollowUp({
            branch: b.code,
            month,
            currency: m?.currency ?? b.company.currency,
            utilities: m?.utilities ?? null,
            flags,
            share: m?.share ?? null,
            rise: m?.rise ?? null,
            budget: m?.budget ?? null,
            meterSpikes: sp,
          }),
        },
      },
      branchId: b.id,
      // One open follow-up per branch.
      entityType: "branch_utilities",
      entityId: b.id,
    });
  }

  return {
    summary: { month, branches: checked, notRecorded: notRecorded.length, meters },
    findings,
    proposals,
  };
}
