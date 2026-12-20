import "server-only";
import { planBranchWhere } from "./branch-plans";
import { Decimal } from "@/lib/decimal";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { localDay, timesheet } from "@/modules/hr/attendance-rules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { weekStart } from "@/modules/rosters/rules";
import { rosterWeek } from "@/modules/rosters/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { labourShare, minutesBySlot, staffingBands } from "./labour-rules";
import { draftRosterProposal } from "./roster-draft";
import type { NewProposal } from "./replenishment";
import type { Finding, LabourSalesSettings } from "./rules";

/**
 * The labour vs sales agent (DECISIONS.md ADR-178). Per branch the agent's
 * person manages rosters for:
 * - last week's labour cost (worked hours at straight time, as the roster
 *   shows it, ADR-128) as a share of POS net sales, against the entered
 *   target;
 * - over the last weeks, hours whose sales per worked staff-hour (clock-ins,
 *   ADR-080) fall outside the entered range, grouped into bands per weekday;
 *   when there are some, a roster review for next week is proposed. Taking it
 *   on records the decision; no shift is changed by the agent.
 * Without targets nothing is judged, and it says so.
 */

const dec = (v: unknown) => new Decimal(v === null || v === undefined ? 0 : String(v));

export function canRunLabourSales(ctx: TenantContext) {
  return (
    holdsAnyGrant(ctx.grants, "rosters.manage") &&
    holdsAnyGrant(ctx.grants, "payroll.view") &&
    (holdsAnyGrant(ctx.grants, "pos.view") || holdsAnyGrant(ctx.grants, "pos.manage"))
  );
}

export async function runLabourSales(
  ctx: TenantContext,
  settings: LabourSalesSettings & { skipBranchIds?: string[] },
  count: () => void,
  now = new Date(),
) {
  const org = ctx.organizationId;
  const scope = accessibleScope(ctx.grants, "rosters.manage");
  const branches = await withTenantTx(org, (tx) =>
    tx.branch.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        // Chosen branches, within the person's access, less those with their own plan (ADR-190).
        ...planBranchWhere(settings, scope.all ? "all" : scope.branchIds),
      },
      select: { id: true, code: true, timeZone: true, company: { select: { currency: true } } },
      orderBy: { code: "asc" },
    }),
  );
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  const range =
    settings.minSalesPerLabourHour && settings.maxSalesPerLabourHour
      ? {
          min: new Decimal(settings.minSalesPerLabourHour),
          max: new Decimal(settings.maxSalesPerLabourHour),
        }
      : null;
  if (settings.labourTargetPercent === null && !range)
    findings.push({
      severity: "INFO",
      code: "LABOUR_TARGETS_MISSING",
      params: {},
      link: "agents",
    });
  let bandsTotal = 0;
  for (const b of branches) {
    const tz = b.timeZone ?? ctx.timeZone;
    const today = businessDate(tz, now);
    const lastWeek = addDays(weekStart(today), -7);
    const lastSunday = addDays(lastWeek, 6);
    const currency = b.company.currency;

    if (settings.labourTargetPercent !== null) {
      const week = await rosterWeek(ctx, { branchId: b.id, week: lastWeek });
      count();
      const cost = week?.totals.cost;
      const sales = await withTenantTx(org, (tx) =>
        tx.posOrder.aggregate({
          where: {
            organizationId: org,
            branchId: b.id,
            status: "PAID",
            businessDate: {
              gte: new Date(`${lastWeek}T00:00:00Z`),
              lte: new Date(`${lastSunday}T00:00:00Z`),
            },
          },
          _sum: { netAmount: true },
        }),
      );
      count();
      const net = dec(sales._sum.netAmount);
      const share = cost ? labourShare(dec(cost.worked), net) : null;
      if (cost && share && share.gt(settings.labourTargetPercent))
        findings.push({
          severity: "WARNING",
          code: "LABOUR_SHARE_HIGH",
          params: {
            branch: b.code,
            week: lastWeek,
            share: share.toFixed(1),
            target: String(settings.labourTargetPercent),
            cost: cost.worked,
            sales: net.toFixed(2),
            currency,
            uncosted: cost.uncosted,
          },
          link: `hr/rosters?branch=${b.id}&week=${lastWeek}`,
          branchId: b.id,
        });
    }

    if (!range) continue;
    // Next week's draft roster from the forecast, when chosen (ADR-296).
    if (settings.draftRoster) {
      const draft = await draftRosterProposal(
        ctx,
        { id: b.id, code: b.code, currency },
        {
          thisWeek: weekStart(today),
          weeks: settings.weeks,
          perHour: range.min.plus(range.max).dividedBy(2),
        },
      );
      count();
      if (draft) proposals.push(draft);
    }
    const from = addDays(lastWeek, -7 * (settings.weeks - 1));
    const { punches, sales } = await withTenantTx(org, async (tx) => ({
      punches: await tx.attendancePunch.findMany({
        where: {
          organizationId: org,
          branchId: b.id,
          voidedAt: null,
          at: {
            gte: new Date(`${addDays(from, -1)}T00:00:00Z`),
            lt: new Date(`${addDays(lastSunday, 2)}T00:00:00Z`),
          },
        },
        select: { employeeId: true, kind: true, at: true },
      }),
      sales: await tx.$queryRaw<Array<{ wd: number; h: number; net: unknown }>>`
        SELECT extract(isodow FROM o."ordered_at" AT TIME ZONE ${tz})::int AS wd,
          extract(hour FROM o."ordered_at" AT TIME ZONE ${tz})::int AS h,
          SUM(o."net_amount") AS net
        FROM "pos_orders" o
        WHERE o."organization_id" = ${org}::uuid AND o."branch_id" = ${b.id}::uuid
          AND o."status"::text = 'PAID'
          AND o."business_date" >= ${from}::date AND o."business_date" <= ${lastSunday}::date
        GROUP BY 1, 2`,
    }));
    count();
    const byEmployee = new Map<string, Array<{ kind: "IN" | "OUT"; at: Date }>>();
    for (const p of punches)
      byEmployee.set(p.employeeId, [
        ...(byEmployee.get(p.employeeId) ?? []),
        { kind: p.kind as "IN" | "OUT", at: p.at },
      ]);
    const sessions = [...byEmployee.values()].flatMap((list) =>
      timesheet(list, tz, now)
        .filter((d) => d.day >= from && d.day <= lastSunday)
        .flatMap((d) => d.sessions)
        .filter((s) => s.in && localDay(s.in, tz) <= lastSunday),
    );
    const bands = staffingBands({
      minutes: minutesBySlot(sessions, tz),
      sales: new Map(sales.map((s) => [`${s.wd}:${s.h}`, dec(s.net)])),
      weeks: settings.weeks,
      minPerHour: range.min,
      maxPerHour: range.max,
    });
    if (bands.length === 0) continue;
    bandsTotal += bands.length;
    for (const band of bands.slice(0, 20))
      findings.push({
        severity: "INFO",
        code: band.direction === "OVER" ? "STAFFING_OVER" : "STAFFING_UNDER",
        params: {
          branch: b.code,
          day: band.weekday,
          from: String(band.from).padStart(2, "0"),
          to: String(band.to).padStart(2, "0"),
          staff: band.avgStaff,
          suggested: band.suggestedStaff,
          sales: band.avgSales,
          currency,
        },
        link: `hr/rosters?branch=${b.id}`,
        branchId: b.id,
      });
    // One review per branch and coming week, whatever happened to it.
    const nextWeek = addDays(weekStart(today), 7);
    const already = await withTenantTx(org, (tx) =>
      tx.agentProposal.count({
        where: {
          organizationId: org,
          kind: "ROSTER_REVIEW",
          branchId: b.id,
          status: { in: ["OPEN", "APPROVED", "REJECTED"] },
          detail: { path: ["week"], equals: nextWeek },
        },
      }),
    );
    if (already) continue;
    proposals.push({
      kind: "ROSTER_REVIEW",
      title: `${b.code} · ${nextWeek}`,
      detail: {
        branch: b.code,
        week: nextWeek,
        weeksLookedAt: settings.weeks,
        minSalesPerLabourHour: range.min.toFixed(2),
        maxSalesPerLabourHour: range.max.toFixed(2),
        currency,
        bands: bands.slice(0, 20),
      },
      branchId: b.id,
    });
  }
  return {
    summary: { branches: branches.length, bands: bandsTotal, reviews: proposals.length },
    findings,
    proposals,
  };
}
