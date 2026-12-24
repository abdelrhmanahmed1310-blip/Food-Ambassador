import "server-only";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { featureOn } from "@/modules/features/access";
import { nextDocumentNumber } from "@/modules/inventory/posting";
import { businessDate } from "@/modules/inventory/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import {
  isOpen,
  noteSchema,
  raiseSchema,
  responseSchema,
  scarOverdue,
  sendBackSchema,
} from "./scar-rules";

/**
 * Supplier corrective action requests (DECISIONS.md ADR-308). Quality or
 * purchasing staff raise one against a supplier, from a rejected delivery, a
 * non-conformance, a complaint or a supplier audit; record the supplier's
 * answer; and a second person verifies and closes it.
 */

export const canViewScars = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "foodsafety.view") || holdsAnyGrant(ctx.grants, "suppliers.view");
export const canManageScars = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "foodsafety.manage") || hasPermission(ctx.grants, "suppliers.manage");

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

async function log(
  tx: Tx,
  ctx: TenantContext,
  s: { id: string; number: string },
  action: string,
  changes: object = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `scar.${action}`,
    entityType: "supplier_corrective_request",
    entityId: s.id,
    changes: { number: s.number, ...changes },
  });
}

export async function raiseScar(ctx: TenantContext, rawInput: unknown) {
  if (!canManageScars(ctx)) throw forbidden();
  const parsed = raiseSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  const today = businessDate(ctx.timeZone);
  if (v.responseDueOn < today)
    throw businessRuleViolation("SCAR_DUE_IN_PAST", "The response date is in the past", {
      field: "responseDueOn",
    });
  return withTenantTx(ctx.organizationId, async (tx) => {
    const supplier = await tx.supplier.findFirst({
      where: { organizationId: ctx.organizationId, id: v.supplierId },
      select: { id: true, code: true },
    });
    if (!supplier) throw notFound("Supplier");
    if (v.nonConformanceId) {
      const nc = await tx.nonConformance.findFirst({
        where: { organizationId: ctx.organizationId, id: v.nonConformanceId },
        select: { branchId: true },
      });
      if (!nc || !hasPermission(ctx.grants, "foodsafety.view", { branchId: nc.branchId }))
        throw notFound("Non-conformance");
    }
    if (v.auditId) {
      const a = await tx.audit.findFirst({
        where: { organizationId: ctx.organizationId, id: v.auditId },
        select: { supplierId: true, branchId: true },
      });
      if (!a || !hasPermission(ctx.grants, "foodsafety.view", { branchId: a.branchId }))
        throw notFound("Audit");
      if (a.supplierId && a.supplierId !== supplier.id)
        throw businessRuleViolation(
          "SCAR_AUDIT_OTHER_SUPPLIER",
          "The audit is of another supplier",
          {
            field: "auditId",
          },
        );
    }
    const number = await nextDocumentNumber(
      tx,
      ctx.organizationId,
      "SCAR",
      Number(today.slice(0, 4)),
    );
    const s = await tx.supplierCorrectiveRequest.create({
      data: {
        organizationId: ctx.organizationId,
        number,
        supplierId: supplier.id,
        source: v.source,
        nonConformanceId: v.nonConformanceId ?? null,
        auditId: v.auditId ?? null,
        title: v.title,
        description: v.description,
        responseDueOn: asDate(v.responseDueOn),
        requestedByUserId: ctx.userId,
      },
      select: { id: true, number: true },
    });
    await log(tx, ctx, s, "raised", { supplier: supplier.code, source: v.source, title: v.title });
    return s;
  });
}

async function lockScar(tx: Tx, ctx: TenantContext, id: string) {
  if (!canManageScars(ctx)) throw forbidden();
  await tx.$queryRaw`SELECT 1 FROM "supplier_corrective_requests" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
  const s = await tx.supplierCorrectiveRequest.findFirst({
    where: { organizationId: ctx.organizationId, id },
  });
  if (!s) throw notFound("Corrective action request");
  return s;
}

const wrongStatus = () =>
  businessRuleViolation("SCAR_STATUS", "The request is not at a step where this can be done");

/** The supplier's answer, as they sent it, recorded by staff. */
export async function recordScarResponse(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = responseSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockScar(tx, ctx, id);
    if (s.status !== "OPEN") throw wrongStatus();
    await tx.supplierCorrectiveRequest.update({
      where: { id: s.id },
      data: {
        status: "RESPONDED",
        rootCause: parsed.data.rootCause,
        correctiveAction: parsed.data.correctiveAction,
        preventiveAction: parsed.data.preventiveAction ?? null,
        respondedAt: new Date(),
        respondedByUserId: ctx.userId,
      },
    });
    await log(tx, ctx, s, "responded", parsed.data);
  });
}

/** Not good enough: back to the supplier with the reason and a new date. */
export async function sendBackScar(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = sendBackSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  if (parsed.data.responseDueOn < businessDate(ctx.timeZone))
    throw businessRuleViolation("SCAR_DUE_IN_PAST", "The response date is in the past", {
      field: "responseDueOn",
    });
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockScar(tx, ctx, id);
    if (s.status !== "RESPONDED") throw wrongStatus();
    await tx.supplierCorrectiveRequest.update({
      where: { id: s.id },
      data: {
        status: "OPEN",
        responseDueOn: asDate(parsed.data.responseDueOn),
        rootCause: null,
        correctiveAction: null,
        preventiveAction: null,
        respondedAt: null,
        respondedByUserId: null,
      },
    });
    // The answer sent back stays in the audit log.
    await log(tx, ctx, s, "sent_back", {
      reason: parsed.data.reason,
      responseDueOn: parsed.data.responseDueOn,
      previous: {
        rootCause: s.rootCause,
        correctiveAction: s.correctiveAction,
        preventiveAction: s.preventiveAction,
      },
    });
  });
}

/** Verified and closed by someone other than the person who recorded the answer. */
export async function closeScar(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockScar(tx, ctx, id);
    if (s.status !== "RESPONDED") throw wrongStatus();
    if (s.respondedByUserId === ctx.userId)
      throw businessRuleViolation(
        "SELF_VERIFICATION_NOT_ALLOWED",
        "Someone other than the person who recorded the answer must verify it",
      );
    await tx.supplierCorrectiveRequest.update({
      where: { id: s.id },
      data: {
        status: "CLOSED",
        closeNote: parsed.data.note,
        closedAt: new Date(),
        closedByUserId: ctx.userId,
      },
    });
    await log(tx, ctx, s, "closed", parsed.data);
  });
}

export async function cancelScar(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockScar(tx, ctx, id);
    if (!isOpen(s.status)) throw wrongStatus();
    await tx.supplierCorrectiveRequest.update({
      where: { id: s.id },
      data: { status: "CANCELLED", cancelReason: parsed.data.note },
    });
    await log(tx, ctx, s, "cancelled", { reason: parsed.data.note });
  });
}

const include = {
  supplier: { select: { id: true, code: true, name: true } },
  nonConformance: { select: { id: true, number: true } },
  audit: { select: { id: true, number: true } },
} as const;

export async function listScars(
  ctx: TenantContext,
  filters: { supplierId?: string; open?: boolean } = {},
) {
  if (!canViewScars(ctx)) throw forbidden();
  const today = businessDate(ctx.timeZone);
  return withTenantTx(ctx.organizationId, async (tx) =>
    (
      await tx.supplierCorrectiveRequest.findMany({
        where: {
          organizationId: ctx.organizationId,
          ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
          ...(filters.open ? { status: { in: ["OPEN", "RESPONDED"] } } : {}),
        },
        include,
        orderBy: { requestedAt: "desc" },
        take: 200,
      })
    ).map((s) => ({ ...s, overdue: scarOverdue(s.status, day(s.responseDueOn), today) })),
  );
}

export async function getScar(ctx: TenantContext, id: string) {
  if (!canViewScars(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await tx.supplierCorrectiveRequest.findFirst({
      where: { organizationId: ctx.organizationId, id },
      include,
    });
    if (!s) throw notFound("Corrective action request");
    const ids = [s.requestedByUserId, s.respondedByUserId, s.closedByUserId].filter(
      (x): x is string => Boolean(x),
    );
    const users = await tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    const name = (u: string | null) => (u ? (users.find((x) => x.id === u)?.name ?? null) : null);
    const manage = canManageScars(ctx);
    return {
      scar: s,
      overdue: scarOverdue(s.status, day(s.responseDueOn), businessDate(ctx.timeZone)),
      names: {
        requestedBy: name(s.requestedByUserId),
        respondedBy: name(s.respondedByUserId),
        closedBy: name(s.closedByUserId),
      },
      can: {
        respond: manage && s.status === "OPEN",
        review: manage && s.status === "RESPONDED",
        close: manage && s.status === "RESPONDED" && s.respondedByUserId !== ctx.userId,
        cancel: manage && isOpen(s.status),
      },
    };
  });
}

/**
 * Daily (ADR-308): a request still waiting for the supplier's answer after its
 * due date is told, once per due date, to whoever raised it and to the
 * organization's food safety managers.
 */
export async function alertOverdueScars(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", supplierCorrectiveRequests: { some: { status: "OPEN" } } },
      select: { id: true, timeZone: true, disabledFeatures: true },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    if (!featureOn(o, "safety.audits")) continue;
    const today = businessDate(o.timeZone, now);
    sent += await withTenantTx(o.id, async (tx) => {
      const late = await tx.supplierCorrectiveRequest.findMany({
        where: { organizationId: o.id, status: "OPEN", responseDueOn: { lt: asDate(today) } },
        include: { supplier: { select: { code: true } } },
      });
      if (late.length === 0) return 0;
      const managers = (await membersWithGrantsInTx(tx, o.id))
        .filter((m) => hasPermission(m.grants, "foodsafety.manage"))
        .map((m) => m.userId);
      let n = 0;
      for (const s of late)
        n += await notifyInTx(tx, o.id, [s.requestedByUserId, ...managers], {
          kind: "SCAR_OVERDUE",
          params: { number: s.number, supplier: s.supplier.code, due: day(s.responseDueOn) },
          entityType: "supplier_corrective_request",
          entityId: s.id,
          link: `suppliers/corrective-requests/${s.id}`,
          dedupeKey: `scar-overdue:${s.id}:${day(s.responseDueOn)}`,
        });
      return n;
    });
  }
  return { sent };
}

/** Suppliers to raise a request against or audit (active ones, by code). */
export async function scarSupplierOptions(ctx: TenantContext) {
  if (!canViewScars(ctx)) return [];
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.supplier.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
  );
}
