import "server-only";
import { accessibleScope, hasPermission, type Grant } from "@/modules/access/authorize";
import { ORGANIZATION_READ_PERMISSIONS } from "@/modules/access/permissions";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { featureOn } from "@/modules/features/access";
import { addDays } from "@/modules/inventory/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, notFound, validationFailed } from "@/server/errors";
import {
  dayStatus,
  daysOf,
  isScheduledOn,
  localDateTime,
  scheduleSchema,
  type DayStatus,
} from "./schedule-rules";
import { loadBranch, requireAnywhere } from "./service";

/**
 * Checklists by shift (DECISIONS.md ADR-303): when each checklist is due at a
 * branch, today's list with its status, the share done on time, and a notice
 * when one is overdue. Doing a checklist is unchanged (ADR-035).
 */

/** The person holds `roleKey` at the branch (any permission of that role covers it). */
function holdsRoleAt(grants: readonly Grant[], roleKey: string, branchId: string) {
  // Master-data read grants are organization-wide whatever the role's scope (ADR-027),
  // so they say nothing about where the role is held.
  return grants.some(
    (g) =>
      g.roleKey === roleKey &&
      !ORGANIZATION_READ_PERMISSIONS.has(g.permission) &&
      hasPermission([g], g.permission, { branchId }),
  );
}

/** Whose job it is: the role's holders at the branch, else anyone who records food safety there. */
export function isMine(
  grants: readonly Grant[],
  s: { roleKey: string | null; branchId: string },
): boolean {
  return s.roleKey
    ? holdsRoleAt(grants, s.roleKey, s.branchId)
    : hasPermission(grants, "foodsafety.record", { branchId: s.branchId });
}

export async function createSchedule(ctx: TenantContext, rawInput: unknown) {
  const parsed = scheduleSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const input = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    await loadBranch(tx, ctx, input.branchId, "foodsafety.manage");
    const tpl = await tx.checklistTemplate.findFirst({
      where: { organizationId: ctx.organizationId, id: input.templateId, archivedAt: null },
      select: { id: true, name: true },
    });
    if (!tpl) throw notFound("Checklist");
    if (
      input.roleKey &&
      !(await tx.role.findFirst({
        where: { organizationId: ctx.organizationId, key: input.roleKey },
        select: { id: true },
      }))
    )
      throw businessRuleViolation("ROLE_NOT_FOUND", "Choose one of the organization's roles", {
        field: "roleKey",
      });
    try {
      const s = await tx.checklistSchedule.create({
        data: {
          organizationId: ctx.organizationId,
          templateId: tpl.id,
          branchId: input.branchId,
          shift: input.shift,
          dueTime: input.dueTime,
          days: input.days,
          roleKey: input.roleKey ?? null,
          createdByUserId: ctx.userId,
        },
        select: { id: true },
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "checklist_schedule.created",
        entityType: "checklist_schedule",
        entityId: s.id,
        changes: { ...input, days: daysOf(input.days) },
      });
      return s;
    } catch (e) {
      if ((e as { code?: string }).code === "P2002")
        throw businessRuleViolation(
          "SCHEDULE_EXISTS",
          "This checklist is already scheduled at this branch",
          { field: "templateId" },
        );
      throw e;
    }
  });
}

export async function removeSchedule(ctx: TenantContext, scheduleId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await tx.checklistSchedule.findFirst({
      where: { organizationId: ctx.organizationId, id: scheduleId, archivedAt: null },
      select: { id: true, branchId: true, templateId: true },
    });
    if (!s || !hasPermission(ctx.grants, "foodsafety.view", { branchId: s.branchId }))
      throw notFound("Schedule");
    await loadBranch(tx, ctx, s.branchId, "foodsafety.manage");
    await tx.checklistSchedule.update({ where: { id: s.id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, actorOf(ctx), {
      action: "checklist_schedule.removed",
      entityType: "checklist_schedule",
      entityId: s.id,
      changes: { templateId: s.templateId, branchId: s.branchId },
    });
  });
}

/** Roles to pick from for a schedule. */
export async function scheduleRoleOptions(ctx: TenantContext) {
  requireAnywhere(ctx, "foodsafety.manage");
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.role.findMany({
      where: { organizationId: ctx.organizationId },
      select: { key: true, name: true },
      orderBy: { name: "asc" },
    }),
  );
}

async function schedulesInTx(tx: Tx, organizationId: string, branchIds: string[] | null) {
  return tx.checklistSchedule.findMany({
    where: {
      organizationId,
      archivedAt: null,
      template: { archivedAt: null },
      ...(branchIds ? { branchId: { in: branchIds } } : {}),
    },
    include: {
      template: { select: { id: true, name: true } },
      branch: { select: { id: true, code: true, name: true, timeZone: true } },
    },
    orderBy: [{ branch: { code: "asc" } }, { dueTime: "asc" }],
  });
}

type ScheduleRow = Awaited<ReturnType<typeof schedulesInTx>>[number];

/** Each schedule's status on each of the given local dates (only the days it is scheduled). */
async function statusesInTx(
  tx: Tx,
  organizationId: string,
  schedules: readonly ScheduleRow[],
  dates: (tz: string) => string[],
  now: Date,
  fallbackTz: string,
) {
  if (schedules.length === 0) return [];
  const all = schedules.flatMap((s) => dates(s.branch.timeZone ?? fallbackTz));
  const earliest = [...all].sort()[0]!;
  const runs = await tx.checklistRun.findMany({
    where: {
      organizationId,
      OR: schedules.map((s) => ({ templateId: s.templateId, branchId: s.branchId })),
      // A day earlier covers time zones ahead of UTC.
      completedAt: { gte: new Date(`${addDays(earliest, -1)}T00:00:00Z`) },
    },
    select: { templateId: true, branchId: true, completedAt: true },
  });
  return schedules.flatMap((s) => {
    const tz = s.branch.timeZone ?? fallbackTz;
    const local = localDateTime(now, tz);
    const mine = runs
      .filter((r) => r.templateId === s.templateId && r.branchId === s.branchId)
      .map((r) => localDateTime(r.completedAt, tz));
    return (
      dates(tz)
        // Not before the schedule existed, and only on its weekdays.
        .filter((d) => isScheduledOn(s.days, d) && d >= localDateTime(s.createdAt, tz).date)
        .map((date) => ({
          schedule: s,
          date,
          status: dayStatus(
            s.dueTime,
            date,
            local,
            mine.filter((r) => r.date === date).map((r) => r.time),
          ) as DayStatus,
          doneAt:
            mine
              .filter((r) => r.date === date)
              .map((r) => r.time)
              .sort()[0] ?? null,
        }))
    );
  });
}

function viewBranches(ctx: TenantContext) {
  const s = accessibleScope(ctx.grants, "foodsafety.view");
  return s.all ? null : s.branchIds;
}

/** Every live schedule the person may see, for the schedules list. */
export async function listSchedules(ctx: TenantContext) {
  requireAnywhere(ctx, "foodsafety.view");
  return withTenantTx(ctx.organizationId, async (tx) =>
    (await schedulesInTx(tx, ctx.organizationId, viewBranches(ctx))).map((s) => ({
      ...s,
      weekdays: daysOf(s.days),
      canRemove: hasPermission(ctx.grants, "foodsafety.manage", { branchId: s.branchId }),
    })),
  );
}

/** Today's scheduled checklists in the branches the person may see, each with its status. */
export async function todaysChecklists(ctx: TenantContext, now = new Date()) {
  requireAnywhere(ctx, "foodsafety.view");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const schedules = await schedulesInTx(tx, ctx.organizationId, viewBranches(ctx));
    const rows = await statusesInTx(
      tx,
      ctx.organizationId,
      schedules,
      (tz) => [localDateTime(now, tz).date],
      now,
      ctx.timeZone,
    );
    return rows.map((r) => ({
      ...r,
      mine: isMine(ctx.grants, r.schedule),
      canRun: hasPermission(ctx.grants, "foodsafety.record", { branchId: r.schedule.branchId }),
    }));
  });
}

/**
 * The last `days` full days: how many scheduled checklists were due, done on
 * time, done late and missed (for the Control Tower). Today is left out, as it
 * is not over yet.
 */
export async function checklistsOnTime(ctx: TenantContext, days = 7, now = new Date()) {
  requireAnywhere(ctx, "foodsafety.view");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const schedules = await schedulesInTx(tx, ctx.organizationId, viewBranches(ctx));
    const rows = await statusesInTx(
      tx,
      ctx.organizationId,
      schedules,
      (tz) => {
        const today = localDateTime(now, tz).date;
        return Array.from({ length: days }, (_, i) => addDays(today, -(i + 1)));
      },
      now,
      ctx.timeZone,
    );
    return {
      due: rows.length,
      onTime: rows.filter((r) => r.status === "DONE").length,
      late: rows.filter((r) => r.status === "DONE_LATE").length,
      missed: rows.filter((r) => r.status === "MISSED").length,
    };
  });
}

/**
 * Hourly (ADR-303): a checklist past its due time today and not done is told,
 * once a day, to the people whose job it is at the branch and to the branch's
 * food safety managers. Nothing is filled in or changed.
 */
export async function alertOverdueChecklists(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", checklistSchedules: { some: { archivedAt: null } } },
      select: { id: true, timeZone: true, disabledFeatures: true },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    if (!featureOn(o, "safety.checklists")) continue;
    sent += await withTenantTx(o.id, async (tx) => {
      const schedules = await schedulesInTx(tx, o.id, null);
      const overdue = (
        await statusesInTx(
          tx,
          o.id,
          schedules,
          (tz) => [localDateTime(now, tz).date],
          now,
          o.timeZone,
        )
      ).filter((r) => r.status === "OVERDUE");
      if (overdue.length === 0) return 0;
      const members = await membersWithGrantsInTx(tx, o.id);
      let n = 0;
      for (const r of overdue) {
        const s = r.schedule;
        const to = members
          .filter(
            (m) =>
              isMine(m.grants, s) ||
              hasPermission(m.grants, "foodsafety.manage", { branchId: s.branchId }),
          )
          .map((m) => m.userId);
        n += await notifyInTx(tx, o.id, to, {
          kind: "CHECKLIST_OVERDUE",
          params: {
            checklist: s.template.name.slice(0, 120),
            branch: s.branch.code,
            due: s.dueTime,
          },
          entityType: "checklist_schedule",
          entityId: s.id,
          link: `food-safety/checklists/${s.templateId}?branch=${s.branchId}`,
          dedupeKey: `checklist-overdue:${s.id}:${r.date}`,
        });
      }
      return n;
    });
  }
  return { sent };
}
