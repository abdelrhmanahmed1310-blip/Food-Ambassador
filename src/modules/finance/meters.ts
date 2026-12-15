import "server-only";
import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { Decimal, decimalString } from "@/lib/decimal";
import {
  accessibleScope,
  assertPermission,
  hasPermission,
  holdsAnyGrant,
} from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { optionalText, uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { isUniqueViolation } from "@/server/db/errors";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, conflict, notFound, validationFailed } from "@/server/errors";

/**
 * Utility meter readings per branch (DECISIONS.md ADR-268): what the
 * electricity, water or gas meter showed on a day, so the energy & utilities
 * agent can see use between bills. One reading per branch, meter and day;
 * a wrong one is deleted and entered again. Recording and deleting need
 * `expenses.manage` at the branch; viewing needs `expenses.view` there.
 */

export const METERS = ["ELECTRICITY", "WATER", "GAS"] as const;
export type MeterCode = (typeof METERS)[number];

/** Readings shown and used, going back this many days. */
export const METER_HISTORY_DAYS = 120;

export const canSeeMeters = (ctx: TenantContext) => holdsAnyGrant(ctx.grants, "expenses.view");

const readingSchema = z.object({
  branchId: uuidSchema,
  meter: z.enum(METERS, { error: "invalidOption" }),
  readOn: z.string({ error: "required" }).trim().refine(isCalendarDate, { error: "invalidDate" }),
  reading: decimalString({ maxScale: 3, min: "0", max: "99999999999999999" }),
  note: optionalText(300),
});

export async function recordMeterReading(ctx: TenantContext, raw: unknown) {
  const parsed = readingSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const input = parsed.data;
  assertPermission(ctx.grants, "expenses.manage", { branchId: input.branchId });
  try {
    return await withTenantTx(ctx.organizationId, async (tx) => {
      const branch = await tx.branch.findFirst({
        where: { organizationId: ctx.organizationId, id: input.branchId, archivedAt: null },
        select: { id: true, timeZone: true },
      });
      if (!branch) throw notFound("Branch");
      if (input.readOn > businessDate(branch.timeZone ?? ctx.timeZone))
        throw businessRuleViolation("DATE_IN_FUTURE", "The date is in the future", {
          field: "readOn",
        });
      const r = await tx.utilityMeterReading.create({
        data: {
          organizationId: ctx.organizationId,
          branchId: branch.id,
          meter: input.meter,
          readOn: new Date(`${input.readOn}T00:00:00Z`),
          reading: input.reading,
          note: input.note ?? null,
          recordedByUserId: ctx.userId,
        },
        select: { id: true },
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "meter_reading.recorded",
        entityType: "utility_meter_reading",
        entityId: r.id,
        changes: input,
      });
      return r;
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict("Meter reading already recorded", {
        field: "readOn",
        reason: "meterReadingTaken",
      });
    throw error;
  }
}

export async function deleteMeterReading(ctx: TenantContext, readingId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const r = await tx.utilityMeterReading.findFirst({
      where: { organizationId: ctx.organizationId, id: readingId },
      select: { id: true, branchId: true, meter: true, readOn: true, reading: true },
    });
    if (!r || !hasPermission(ctx.grants, "expenses.view", { branchId: r.branchId }))
      throw notFound("Meter reading");
    assertPermission(ctx.grants, "expenses.manage", { branchId: r.branchId });
    await tx.utilityMeterReading.delete({ where: { id: r.id } });
    await recordAudit(tx, actorOf(ctx), {
      action: "meter_reading.deleted",
      entityType: "utility_meter_reading",
      entityId: r.id,
      changes: {
        branchId: r.branchId,
        meter: r.meter,
        readOn: r.readOn.toISOString().slice(0, 10),
        reading: r.reading.toString(),
      },
    });
  });
}

/** The last {@link METER_HISTORY_DAYS} days of readings at the branches the person sees, newest first. */
export async function listMeterReadings(ctx: TenantContext) {
  const scope = accessibleScope(ctx.grants, "expenses.view");
  const since = addDays(businessDate(ctx.timeZone), -METER_HISTORY_DAYS);
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.utilityMeterReading.findMany({
      where: {
        organizationId: ctx.organizationId,
        readOn: { gte: new Date(`${since}T00:00:00Z`) },
        ...(scope.all ? {} : { branchId: { in: scope.branchIds } }),
      },
      select: {
        id: true,
        branchId: true,
        meter: true,
        readOn: true,
        reading: true,
        note: true,
        branch: { select: { code: true } },
      },
      orderBy: [{ readOn: "desc" }, { meter: "asc" }],
      take: 2000,
    }),
  );
  return rows.map((r) => ({
    id: r.id,
    branchId: r.branchId,
    branch: r.branch.code,
    meter: r.meter as MeterCode,
    readOn: r.readOn.toISOString().slice(0, 10),
    reading: new Decimal(r.reading.toString()).toFixed(3),
    note: r.note,
    canDelete: hasPermission(ctx.grants, "expenses.manage", { branchId: r.branchId }),
  }));
}

/** Branches where this person may record readings. */
export async function meterBranches(ctx: TenantContext) {
  const scope = accessibleScope(ctx.grants, "expenses.manage");
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.branch.findMany({
      where: {
        organizationId: ctx.organizationId,
        archivedAt: null,
        ...(scope.all ? {} : { id: { in: scope.branchIds } }),
      },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
  );
}
