import "server-only";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { featureOn } from "@/modules/features/access";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx, type Tx } from "@/server/db/transactions";
import { forbidden, validationFailed } from "@/server/errors";
import {
  escalationDue,
  PRIORITIES,
  responseState,
  targetsFrom,
  targetsSchema,
  type ResponseTargets,
} from "./priority-rules";

/**
 * Risk priority, response targets and escalation for non-conformances
 * (DECISIONS.md ADR-301). Nothing here closes or changes an issue: people
 * decide; this tells the right people, and tells more of them when an issue
 * waits too long.
 */

export async function responseTargetsInTx(
  tx: Tx,
  organizationId: string,
): Promise<ResponseTargets> {
  return targetsFrom(
    await tx.ncResponseTarget.findMany({
      where: { organizationId },
      select: { priority: true, respondHours: true, resolveDays: true },
    }),
  );
}

export async function responseTargets(ctx: TenantContext) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) throw forbidden();
  return withTenantTx(ctx.organizationId, (tx) => responseTargetsInTx(tx, ctx.organizationId));
}

/** Organization-wide food safety managers set the targets for every branch. */
export const canSetResponseTargets = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "foodsafety.manage");

export async function setResponseTargets(ctx: TenantContext, rawInput: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = targetsSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const before = await responseTargetsInTx(tx, ctx.organizationId);
    for (const priority of PRIORITIES) {
      const t = parsed.data[priority];
      await tx.ncResponseTarget.upsert({
        where: { organizationId_priority: { organizationId: ctx.organizationId, priority } },
        create: { organizationId: ctx.organizationId, priority, ...t },
        update: t,
      });
    }
    await recordAudit(tx, actorOf(ctx), {
      action: "non_conformance.response_targets_set",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { before, after: parsed.data },
    });
    return parsed.data;
  });
}

/** Those who manage food safety at the branch: they act on its issues. */
async function branchManagersInTx(tx: Tx, organizationId: string, branchId: string) {
  return (await membersWithGrantsInTx(tx, organizationId))
    .filter((m) => hasPermission(m.grants, "foodsafety.manage", { branchId }))
    .map((m) => m.userId);
}

/**
 * A P1 (critical) issue is told at once to everyone who manages food safety at
 * its branch, the person who raised it excepted (ADR-301).
 */
export async function alertCriticalInTx(
  tx: Tx,
  ctx: TenantContext,
  nc: { id: string; number: string; branchId: string; title: string },
) {
  const to = (await branchManagersInTx(tx, ctx.organizationId, nc.branchId)).filter(
    (u) => u !== ctx.userId,
  );
  return notifyInTx(tx, ctx.organizationId, to, {
    kind: "NC_CRITICAL_RAISED",
    params: { number: nc.number, title: nc.title.slice(0, 120) },
    entityType: "non_conformance",
    entityId: nc.id,
    link: `food-safety/non-conformances/${nc.id}`,
    dedupeKey: `nc-critical:${nc.id}`,
  });
}

/**
 * Hourly (ADR-301): open issues past their time to respond are brought to the
 * branch's food safety managers; past their time to resolve, also to the
 * organization-wide food safety managers and the settings managers. Each step
 * is sent once per issue.
 */
export async function escalateNonConformances(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", nonConformances: { some: { status: { not: "CLOSED" } } } },
      select: { id: true, disabledFeatures: true },
    }),
  );
  let escalated = 0;
  for (const o of orgs) {
    if (!featureOn(o, "safety.nonConformances")) continue;
    escalated += await withTenantTx(o.id, async (tx) => {
      const targets = await responseTargetsInTx(tx, o.id);
      const open = await tx.nonConformance.findMany({
        where: { organizationId: o.id, status: { not: "CLOSED" }, escalationLevel: { lt: 2 } },
        select: {
          id: true,
          number: true,
          title: true,
          branchId: true,
          severity: true,
          status: true,
          raisedAt: true,
          escalationLevel: true,
        },
      });
      const due = open.flatMap((nc) => {
        const state = responseState(nc, targets, now);
        const level = escalationDue(state, nc.escalationLevel);
        return level ? [{ nc, state, level }] : [];
      });
      if (due.length === 0) return 0;
      const members = await membersWithGrantsInTx(tx, o.id);
      const orgWide = members
        .filter(
          (m) =>
            hasPermission(m.grants, "foodsafety.manage") ||
            hasPermission(m.grants, "org.settings.manage"),
        )
        .map((m) => m.userId);
      for (const { nc, state, level } of due) {
        const branch = members
          .filter((m) => hasPermission(m.grants, "foodsafety.manage", { branchId: nc.branchId }))
          .map((m) => m.userId);
        await notifyInTx(tx, o.id, level === 2 ? [...branch, ...orgWide] : branch, {
          kind: "NC_ESCALATED",
          params: {
            number: nc.number,
            title: nc.title.slice(0, 120),
            priority: state.priority,
            step: level === 2 ? "resolve" : "respond",
          },
          entityType: "non_conformance",
          entityId: nc.id,
          link: `food-safety/non-conformances/${nc.id}`,
          dedupeKey: `nc-escalated:${nc.id}:${level}`,
        });
        await tx.nonConformance.update({
          where: { organizationId_id: { organizationId: o.id, id: nc.id } },
          data: { escalationLevel: level, escalatedAt: now },
        });
        await recordAudit(
          tx,
          { organizationId: o.id, userId: null },
          {
            action: "non_conformance.escalated",
            entityType: "non_conformance",
            entityId: nc.id,
            changes: { number: nc.number, priority: state.priority, level },
          },
        );
      }
      return due.length;
    });
  }
  return { escalated };
}
