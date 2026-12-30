import "server-only";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { checkSchema, deviceSchema, devicesDue } from "./programs-rules";
import { branchScope, loadBranch, openNonConformanceInTx } from "./service";

/**
 * Pest control monitoring (DECISIONS.md ADR-319): monitoring devices per
 * branch, their inspections (by staff or the contractor) and sightings.
 * Checks are a record and are never edited. High activity can raise a
 * non-conformance in one step; nothing is raised automatically.
 */

export const canSeePest = (ctx: TenantContext) => holdsAnyGrant(ctx.grants, "foodsafety.view");

/** Days of checks shown, and of the activity summary. */
export const PEST_DAYS = 90;

async function audit(
  tx: Tx,
  ctx: TenantContext,
  entityType: string,
  id: string,
  action: string,
  changes: Record<string, unknown>,
) {
  await recordAudit(tx, actorOf(ctx), { action, entityType, entityId: id, changes });
}

export async function pestOverview(ctx: TenantContext) {
  if (!canSeePest(ctx)) throw forbidden();
  const today = businessDate(ctx.timeZone);
  const since = new Date(`${addDays(today, -(PEST_DAYS - 1))}T00:00:00Z`);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const scope = branchScope(ctx);
    const [branches, devices, checks] = await Promise.all([
      tx.branch.findMany({
        where: {
          organizationId: ctx.organizationId,
          archivedAt: null,
          ...(scope.branchId ? { id: scope.branchId } : {}),
        },
        select: { id: true, code: true, name: true },
        orderBy: { code: "asc" },
      }),
      tx.pestDevice.findMany({
        where: { organizationId: ctx.organizationId, archivedAt: null, ...scope },
        include: { branch: { select: { code: true } } },
        orderBy: [{ branchId: "asc" }, { code: "asc" }],
      }),
      tx.pestCheck.findMany({
        where: { organizationId: ctx.organizationId, checkedOn: { gte: since }, ...scope },
        include: {
          device: { select: { code: true, location: true } },
          branch: { select: { code: true } },
        },
        orderBy: [{ checkedOn: "desc" }, { createdAt: "desc" }],
        take: 200,
      }),
    ]);
    const lastByDevice = new Map<string, string>();
    const latest = await tx.pestCheck.groupBy({
      by: ["deviceId"],
      where: { organizationId: ctx.organizationId, deviceId: { in: devices.map((d) => d.id) } },
      _max: { checkedOn: true },
    });
    for (const l of latest)
      if (l.deviceId && l._max.checkedOn)
        lastByDevice.set(l.deviceId, l._max.checkedOn.toISOString().slice(0, 10));
    const due = devicesDue(
      devices.map((d) => ({
        id: d.id,
        code: `${d.branch.code} · ${d.code}`,
        checkEveryDays: d.checkEveryDays,
        lastCheckedOn: lastByDevice.get(d.id) ?? null,
      })),
      today,
    );
    const activity = { NONE: 0, LOW: 0, MEDIUM: 0, HIGH: 0 } as Record<string, number>;
    for (const c of checks) activity[c.activity] += 1;
    return {
      today,
      branches,
      devices: devices.map((d) => ({ ...d, lastCheckedOn: lastByDevice.get(d.id) ?? null })),
      due,
      activity,
      checks: checks.map((c) => ({
        id: c.id,
        checkedOn: c.checkedOn.toISOString().slice(0, 10),
        branch: c.branch.code,
        device: c.device ? `${c.device.code} · ${c.device.location}` : null,
        activity: c.activity,
        pest: c.pest,
        note: c.note,
        byContractor: c.byContractor,
        nonConformanceId: c.nonConformanceId,
        branchId: c.branchId,
      })),
      can: {
        record: holdsAnyGrant(ctx.grants, "foodsafety.record"),
        manage: holdsAnyGrant(ctx.grants, "foodsafety.manage"),
      },
    };
  });
}

/** Add a monitoring device at a branch (food safety managers of that branch). */
export async function createPestDevice(ctx: TenantContext, raw: unknown) {
  const parsed = deviceSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const branch = await loadBranch(tx, ctx, v.branchId, "foodsafety.manage");
    if (
      await tx.pestDevice.count({
        where: { organizationId: ctx.organizationId, branchId: branch.id, code: v.code },
      })
    )
      throw businessRuleViolation("DEVICE_CODE_TAKEN", "A device at this branch has this code", {
        field: "code",
      });
    const d = await tx.pestDevice.create({
      data: {
        organizationId: ctx.organizationId,
        branchId: branch.id,
        code: v.code,
        kind: v.kind,
        location: v.location,
        checkEveryDays: v.checkEveryDays,
      },
    });
    await audit(tx, ctx, "pest_device", d.id, "pest_device.created", {
      code: v.code,
      kind: v.kind,
    });
    return { id: d.id };
  });
}

export async function archivePestDevice(ctx: TenantContext, id: string) {
  const did = uuidSchema.safeParse(id);
  if (!did.success) throw notFound("Device");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const d = await tx.pestDevice.findFirst({
      where: { organizationId: ctx.organizationId, id: did.data, archivedAt: null },
    });
    if (!d) throw notFound("Device");
    await loadBranch(tx, ctx, d.branchId, "foodsafety.manage");
    await tx.pestDevice.update({ where: { id: d.id }, data: { archivedAt: new Date() } });
    await audit(tx, ctx, "pest_device", d.id, "pest_device.archived", { code: d.code });
  });
}

/** Record a device inspection or a sighting (anyone who records food safety at the branch). */
export async function recordPestCheck(ctx: TenantContext, raw: unknown) {
  const parsed = checkSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    let branchId = v.branchId;
    if (v.deviceId) {
      const did = uuidSchema.safeParse(v.deviceId);
      const d = did.success
        ? await tx.pestDevice.findFirst({
            where: { organizationId: ctx.organizationId, id: did.data, archivedAt: null },
          })
        : null;
      if (!d) throw notFound("Device");
      branchId = d.branchId;
    }
    const branch = await loadBranch(tx, ctx, branchId!, "foodsafety.record");
    if (v.checkedOn > businessDate(branch.timeZone ?? ctx.timeZone))
      throw businessRuleViolation("CHECK_IN_FUTURE", "The date is in the future", {
        field: "checkedOn",
      });
    const c = await tx.pestCheck.create({
      data: {
        organizationId: ctx.organizationId,
        branchId: branch.id,
        deviceId: v.deviceId,
        checkedOn: new Date(`${v.checkedOn}T00:00:00Z`),
        activity: v.activity,
        pest: v.activity === "NONE" ? null : v.pest,
        note: v.note ?? null,
        byContractor: v.byContractor,
        recordedByUserId: ctx.userId,
      },
    });
    await audit(tx, ctx, "pest_check", c.id, "pest_check.recorded", {
      activity: v.activity,
      pest: v.pest,
      device: v.deviceId,
    });
    return { id: c.id, activity: c.activity };
  });
}

/** Raise a non-conformance from a check with activity, and link it (a person decides; never automatic). */
export async function raiseNcFromPestCheck(ctx: TenantContext, checkId: string) {
  const cid = uuidSchema.safeParse(checkId);
  if (!cid.success) throw notFound("Check");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const c = await tx.pestCheck.findFirst({
      where: { organizationId: ctx.organizationId, id: cid.data },
      include: { device: { select: { code: true, location: true } } },
    });
    if (!c) throw notFound("Check");
    if (c.activity === "NONE")
      throw businessRuleViolation("NO_ACTIVITY", "The check found no activity");
    if (c.nonConformanceId)
      throw businessRuleViolation("NC_ALREADY_RAISED", "A non-conformance was already raised");
    const branch = await loadBranch(tx, ctx, c.branchId, "foodsafety.record");
    const where = c.device ? `${c.device.code} (${c.device.location})` : "a sighting";
    const nc = await openNonConformanceInTx(tx, ctx, {
      branchId: branch.id,
      timeZone: branch.timeZone,
      title: `Pest activity: ${c.pest ?? "pest"} at ${where}`,
      description: `${c.activity} activity recorded on ${c.checkedOn.toISOString().slice(0, 10)}${c.note ? `: ${c.note}` : "."}`,
      severity: c.activity === "HIGH" ? "HIGH" : "MEDIUM",
      source: "MANUAL",
    });
    await tx.pestCheck.update({ where: { id: c.id }, data: { nonConformanceId: nc.id } });
    return nc;
  });
}

export const canRecordPestAt = (ctx: TenantContext, branchId: string) =>
  hasPermission(ctx.grants, "foodsafety.record", { branchId });
