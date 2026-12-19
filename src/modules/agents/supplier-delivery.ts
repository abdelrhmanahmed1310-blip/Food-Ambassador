import "server-only";
import { Decimal } from "@/lib/decimal";
import { accessibleScope, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import type { NewProposal } from "./replenishment";
import type { Finding, SupplierDeliverySettings } from "./rules";
import {
  daysBetween,
  deliveryFollowUp,
  judgeSupplier,
  leadTimeChange,
  measuredLeadDays,
  type SupplierDeliveries,
} from "./supplier-delivery-rules";

/**
 * The supplier delivery agent (DECISIONS.md ADR-286). Every day it reads,
 * per supplier, the receipts posted over its last days, the orders finished
 * in that time and the orders still not delivered past their expected date,
 * in the warehouses its person may see. With the supplier scorecard's
 * arithmetic it reports deliveries that come late, short or rejected beyond
 * its limits, and proposes one follow-up per supplier with what to agree
 * with them — and, for late deliveries, how many days earlier to order until
 * it improves. It changes no record.
 */

export function canRunSupplierDelivery(ctx: TenantContext) {
  return (
    hasPermission(ctx.grants, "suppliers.view") && holdsAnyGrant(ctx.grants, "purchasing.view")
  );
}

const ZERO = new Decimal(0);
const dec = (v: { toString(): string }) => new Decimal(v.toString());
const sum = <T>(xs: readonly T[], f: (x: T) => Decimal) => xs.reduce((a, x) => a.plus(f(x)), ZERO);
const dateIn = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);

export async function runSupplierDelivery(
  ctx: TenantContext,
  settings: SupplierDeliverySettings,
  count: () => void,
  now = new Date(),
) {
  if (!canRunSupplierDelivery(ctx)) throw forbidden();
  const org = ctx.organizationId;
  const scope = accessibleScope(ctx.grants, "purchasing.view");
  const inScope = scope.all
    ? {}
    : {
        OR: [
          { warehouseId: { in: scope.warehouseIds } },
          { warehouse: { branchId: { in: scope.branchIds } } },
        ],
      };
  const since = new Date(now.getTime() - settings.periodDays * 86_400_000);
  const today = businessDate(ctx.timeZone, now);
  const overdueBefore = addDays(today, -settings.overdueDays);

  const { suppliers, receipts, finished, overdue } = await withTenantTx(org, async (tx) => {
    const receipts = await tx.goodsReceipt.findMany({
      where: { organizationId: org, status: "POSTED", receivedAt: { gte: since }, ...inScope },
      select: {
        supplierId: true,
        receivedAt: true,
        purchaseOrder: { select: { expectedOn: true, approvedAt: true, submittedAt: true } },
        warehouse: { select: { branch: { select: { timeZone: true } } } },
        lines: { select: { acceptedQuantityBase: true, rejectedQuantityBase: true } },
      },
    });
    const finished = await tx.purchaseOrderLine.findMany({
      where: {
        organizationId: org,
        purchaseOrder: {
          status: { in: ["RECEIVED", "CLOSED"] },
          receipts: { some: { status: "POSTED", receivedAt: { gte: since } } },
          ...inScope,
        },
      },
      select: {
        quantityBase: true,
        receivedQuantityBase: true,
        purchaseOrder: { select: { id: true, supplierId: true } },
      },
    });
    const overdue = await tx.purchaseOrder.findMany({
      where: {
        organizationId: org,
        status: { in: ["APPROVED", "PARTIALLY_RECEIVED"] },
        expectedOn: { lt: new Date(`${overdueBefore}T00:00:00Z`) },
        ...inScope,
      },
      select: { supplierId: true, number: true, expectedOn: true },
      orderBy: { expectedOn: "asc" },
    });
    const ids = [
      ...new Set([
        ...receipts.map((r) => r.supplierId),
        ...overdue.map((o) => o.supplierId),
        ...finished.map((l) => l.purchaseOrder.supplierId),
      ]),
    ];
    const suppliers = await tx.supplier.findMany({
      where: { organizationId: org, id: { in: ids } },
      select: { id: true, code: true, name: true, leadTimeDays: true },
      orderBy: { code: "asc" },
    });
    return { suppliers, receipts, finished, overdue };
  });
  count();

  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  let flagged = 0;
  for (const s of suppliers) {
    const orders = new Map<string, { orderedBase: Decimal; acceptedBase: Decimal }>();
    for (const l of finished) {
      if (l.purchaseOrder.supplierId !== s.id) continue;
      const o = orders.get(l.purchaseOrder.id) ?? { orderedBase: ZERO, acceptedBase: ZERO };
      orders.set(l.purchaseOrder.id, {
        orderedBase: o.orderedBase.plus(dec(l.quantityBase)),
        acceptedBase: o.acceptedBase.plus(dec(l.receivedQuantityBase)),
      });
    }
    const input: SupplierDeliveries = {
      receipts: receipts
        .filter((r) => r.supplierId === s.id)
        .map((r) => {
          const accepted = sum(r.lines, (l) => dec(l.acceptedQuantityBase));
          const rejected = sum(r.lines, (l) => dec(l.rejectedQuantityBase));
          return {
            receivedOn: dateIn(r.receivedAt, r.warehouse.branch.timeZone ?? ctx.timeZone),
            expectedOn: r.purchaseOrder.expectedOn?.toISOString().slice(0, 10) ?? null,
            receivedBase: accepted.plus(rejected),
            acceptedBase: accepted,
            rejectedBase: rejected,
            priceVariance: ZERO,
          };
        }),
      finishedOrders: [...orders.values()],
      overdue: overdue
        .filter((o) => o.supplierId === s.id)
        .map((o) => ({ number: o.number, expectedOn: o.expectedOn!.toISOString().slice(0, 10) })),
    };
    const j = judgeSupplier(input, settings);
    // What its deliveries took, against its recorded lead time (ADR-291).
    const leadDays = receipts
      .filter((r) => r.supplierId === s.id)
      .flatMap((r) => {
        const from = r.purchaseOrder.approvedAt ?? r.purchaseOrder.submittedAt;
        const tz = r.warehouse.branch.timeZone ?? ctx.timeZone;
        return from ? [daysBetween(dateIn(from, tz), dateIn(r.receivedAt, tz))] : [];
      });
    const measured = measuredLeadDays(leadDays, settings.minReceipts);
    const newLead = leadTimeChange(s.leadTimeDays, measured, settings.leadTimeGapDays);
    if (newLead !== null) {
      findings.push({
        severity: "INFO",
        code: "DELIVERY_LEAD_TIME",
        params: {
          supplier: s.code,
          days: newLead,
          current: s.leadTimeDays === null ? "none" : String(s.leadTimeDays),
          receipts: leadDays.length,
        },
        link: `suppliers/${s.id}`,
      });
      proposals.push({
        kind: "LEAD_TIME",
        title: `${s.code} · lead time ${s.leadTimeDays ?? "—"} → ${newLead} day(s)`.slice(0, 200),
        detail: {
          agentKind: "SUPPLIER_DELIVERY",
          supplier: s.code,
          supplierId: s.id,
          from: s.leadTimeDays,
          to: newLead,
          receipts: leadDays.length,
        },
        // One open lead time change per supplier.
        entityType: "supplier_lead_time",
        entityId: s.id,
      });
    }
    if (!j.flagged) continue;
    flagged++;
    const link = `suppliers/${s.id}`;
    if (j.late)
      findings.push({
        severity: "WARNING",
        code: "DELIVERY_LATE",
        params: {
          supplier: s.code,
          percent: j.onTime!.toString(),
          receipts: j.receipts,
          days: j.avgDaysLate,
        },
        link,
      });
    if (j.short)
      findings.push({
        severity: "WARNING",
        code: "DELIVERY_SHORT",
        params: { supplier: s.code, percent: j.fill!.toString() },
        link,
      });
    if (j.rejects)
      findings.push({
        severity: "WARNING",
        code: "DELIVERY_REJECTED",
        params: { supplier: s.code, percent: j.rejected!.toString() },
        link,
      });
    if (j.overdue.length)
      findings.push({
        severity: "WARNING",
        code: "DELIVERY_OVERDUE",
        params: {
          supplier: s.code,
          count: j.overdue.length,
          orders: j.overdue
            .slice(0, 5)
            .map((o) => o.number)
            .join(", "),
        },
        link: "purchasing/orders",
      });
    const body = deliveryFollowUp(s.name, j, settings.periodDays);
    proposals.push({
      kind: "FOLLOW_UP",
      title: `${s.code} · deliveries: ${[
        j.late ? `${j.onTime}% on time` : null,
        j.short ? `${j.fill}% filled` : null,
        j.rejects ? `${j.rejected}% rejected` : null,
        j.overdue.length ? `${j.overdue.length} overdue` : null,
      ]
        .filter(Boolean)
        .join(", ")}`.slice(0, 200),
      detail: {
        agentKind: "SUPPLIER_DELIVERY",
        supplierId: s.id,
        onTimePercent: j.onTime?.toString() ?? null,
        fillPercent: j.fill?.toString() ?? null,
        rejectedPercent: j.rejected?.toString() ?? null,
        avgDaysLate: j.avgDaysLate,
        overdue: j.overdue.map((o) => o.number),
        nextStep: {
          kind: "MESSAGE",
          title: {
            en: `Talk to ${s.name} about deliveries`,
            ar: `تواصل مع ${s.name} بشأن التوريد`,
          },
          body,
        },
      },
      // One open follow-up per supplier.
      entityType: "supplier_delivery",
      entityId: s.id,
    });
  }

  return {
    summary: {
      periodDays: settings.periodDays,
      suppliers: suppliers.length,
      receipts: receipts.length,
      flagged,
    },
    findings,
    proposals,
  };
}
