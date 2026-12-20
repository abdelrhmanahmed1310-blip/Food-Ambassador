import "server-only";
import { Decimal } from "@/lib/decimal";
import { addDays } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import { neededHours, planDay, type PatternShift } from "./roster-draft-rules";

/**
 * Next week's draft roster for a branch (DECISIONS.md ADR-296), proposed by
 * the labour vs sales agent: the pattern is the most recent of the last
 * `weeks` weeks that has shifts; each day's sales are forecast as the
 * average of the same weekday over those weeks; the staff-hours needed are
 * the forecast at the middle of the sales-per-staff-hour range. Nothing is
 * proposed when next week already has shifts, or there is no pattern.
 */
export async function draftRosterProposal(
  ctx: TenantContext,
  b: { id: string; code: string; currency: string },
  a: { thisWeek: string; weeks: number; perHour: Decimal },
): Promise<NewProposal | null> {
  const org = ctx.organizationId;
  const nextWeek = addDays(a.thisWeek, 7);
  const from = addDays(a.thisWeek, -7 * a.weeks);
  const data = await withTenantTx(org, async (tx) => {
    const planned = await tx.rosterShift.count({
      where: {
        organizationId: org,
        branchId: b.id,
        cancelledAt: null,
        day: {
          gte: new Date(`${nextWeek}T00:00:00Z`),
          lte: new Date(`${addDays(nextWeek, 6)}T00:00:00Z`),
        },
      },
    });
    if (planned) return null;
    const shifts = await tx.rosterShift.findMany({
      where: {
        organizationId: org,
        branchId: b.id,
        cancelledAt: null,
        day: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${nextWeek}T00:00:00Z`) },
        employee: { status: { not: "TERMINATED" } },
      },
      select: {
        day: true,
        employeeId: true,
        startTime: true,
        endTime: true,
        breakMinutes: true,
        templateId: true,
        employee: { select: { firstName: true, lastName: true } },
      },
    });
    const sales = await tx.$queryRaw<Array<{ day: Date; net: unknown }>>`
      SELECT o."business_date" AS day, SUM(o."net_amount") AS net
      FROM "pos_orders" o
      WHERE o."organization_id" = ${org}::uuid AND o."branch_id" = ${b.id}::uuid
        AND o."status"::text = 'PAID'
        AND o."business_date" >= ${from}::date AND o."business_date" < ${a.thisWeek}::date
      GROUP BY 1`;
    return { shifts, sales };
  });
  if (!data || data.shifts.length === 0) return null;
  // The most recent week that has shifts is the pattern.
  const weekOf = (d: string) => {
    const days = Math.floor(
      (Date.parse(`${d}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
    );
    return addDays(from, Math.floor(days / 7) * 7);
  };
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const pattern = data.shifts
    .map((s) => weekOf(day(s.day)))
    .sort()
    .at(-1)!;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const target = addDays(nextWeek, i);
    // Sales on the same weekday of each looked-at week, averaged over those weeks.
    const same = Array.from({ length: a.weeks }, (_, k) => addDays(from, i + 7 * k));
    const total = data.sales
      .filter((s) => same.includes(day(s.day)))
      .reduce((acc, s) => acc.plus(new Decimal(String(s.net))), new Decimal(0));
    const forecast = total.dividedBy(a.weeks).toDecimalPlaces(2);
    const shifts: PatternShift[] = data.shifts
      .filter((s) => day(s.day) === addDays(pattern, i))
      .map((s) => ({
        employeeId: s.employeeId,
        employee: `${s.employee.firstName} ${s.employee.lastName}`.trim(),
        startTime: s.startTime,
        endTime: s.endTime,
        breakMinutes: s.breakMinutes,
        templateId: s.templateId,
      }));
    const needed = neededHours(forecast, a.perHour);
    const plan = planDay(shifts, needed);
    days.push({
      day: target,
      forecast: forecast.toFixed(2),
      neededHours: needed,
      plannedHours: plan.plannedHours,
      gapHours: plan.gapHours,
      dropped: plan.dropped.length,
      shifts: plan.kept,
    });
  }
  const shiftCount = days.reduce((acc, d) => acc + d.shifts.length, 0);
  if (shiftCount === 0) return null;
  return {
    kind: "ROSTER_DRAFT",
    title: `${b.code} · draft roster for ${nextWeek} · ${shiftCount} shift(s)`.slice(0, 200),
    detail: {
      agentKind: "LABOUR_SALES",
      branch: b.code,
      week: nextWeek,
      pattern,
      perHour: a.perHour.toFixed(2),
      currency: b.currency,
      gapHours: days.reduce((acc, d) => acc + d.gapHours, 0),
      days,
    },
    branchId: b.id,
    // One open draft per branch; a newer week's replaces it.
    entityType: "branch_roster",
    entityId: b.id,
  };
}
