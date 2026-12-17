import "server-only";
import { planBranchWhere } from "./branch-plans";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { branchCompliance } from "@/modules/foodsafety/compliance";
import { listEquipment } from "@/modules/foodsafety/equipment";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import type { Finding, FoodSafetySettings } from "./rules";

/**
 * The food safety agent (DECISIONS.md ADR-142): per branch it may see, it
 * reports corrective actions past their due date, open high and critical
 * non-conformances, equipment overdue for calibration or maintenance, stock
 * past or near its expiry date and a 30-day compliance score (ADR-100) below
 * the set level. For expired stock still available and for equipment in
 * service past its calibration date it proposes raising a non-conformance;
 * the approver raises it with their own access. It changes nothing itself.
 */

const day = (d: Date) => d.toISOString().slice(0, 10);

export function canRunFoodSafety(ctx: TenantContext) {
  return holdsAnyGrant(ctx.grants, "foodsafety.view");
}

export async function runFoodSafety(
  ctx: TenantContext,
  settings: FoodSafetySettings & { skipBranchIds?: string[] },
  count: () => void,
) {
  const org = ctx.organizationId;
  const scope = accessibleScope(ctx.grants, "foodsafety.view");
  const branches = await withTenantTx(org, (tx) =>
    tx.branch.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        // Chosen branches, within the person's access, less those with their own plan (ADR-190).
        ...planBranchWhere(settings, scope.all ? "all" : scope.branchIds),
      },
      select: { id: true, code: true, timeZone: true },
      orderBy: { code: "asc" },
    }),
  );
  count();
  const ids = branches.map((b) => b.id);
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  if (ids.length === 0)
    return { summary: { branches: 0, findings: 0, proposals: 0 }, findings, proposals };
  const today = (b: (typeof branches)[number]) => businessDate(b.timeZone ?? ctx.timeZone);

  const data = await withTenantTx(org, async (tx) => ({
    actions: await tx.correctiveAction.findMany({
      where: {
        organizationId: org,
        status: "OPEN",
        dueOn: { not: null },
        nonConformance: { branchId: { in: ids }, status: { not: "CLOSED" } },
      },
      select: {
        dueOn: true,
        nonConformance: { select: { id: true, number: true, branchId: true } },
      },
    }),
    ncs: await tx.nonConformance.findMany({
      where: {
        organizationId: org,
        branchId: { in: ids },
        status: { not: "CLOSED" },
        severity: { in: ["HIGH", "CRITICAL"] },
      },
      select: { id: true, number: true, branchId: true, severity: true, raisedAt: true },
    }),
    stock: await tx.stockBalance.findMany({
      where: {
        organizationId: org,
        onHandQuantity: { gt: 0 },
        stockStatus: "AVAILABLE",
        warehouse: { branchId: { in: ids }, archivedAt: null },
        lot: {
          expiresOn: {
            not: null,
            lte: new Date(
              `${addDays(businessDate(ctx.timeZone), settings.expiringWithinDays + 1)}T00:00:00Z`,
            ),
          },
        },
      },
      select: {
        onHandQuantity: true,
        warehouse: { select: { code: true, branchId: true } },
        product: { select: { sku: true, baseUom: { select: { code: true } } } },
        lot: { select: { id: true, lotCode: true, expiresOn: true } },
      },
      take: 500,
    }),
  }));
  count();
  // Temperature readings per checkpoint on each branch's yesterday (ADR-285).
  const windows = new Map(
    branches.map((b) => {
      const tz = b.timeZone ?? ctx.timeZone;
      const yesterday = addDays(businessDate(tz), -1);
      return [
        b.id,
        {
          yesterday,
          from: zonedInstant(yesterday, "00:00", tz),
          to: zonedInstant(addDays(yesterday, 1), "00:00", tz),
        },
      ];
    }),
  );
  const readings =
    settings.readingsPerDay > 0
      ? await withTenantTx(org, async (tx) => {
          const earliest = Math.min(...[...windows.values()].map((w) => w.from.getTime()));
          const [checkpoints, records] = await Promise.all([
            tx.safetyCheckpoint.findMany({
              where: { organizationId: org, branchId: { in: ids }, archivedAt: null },
              select: { id: true, code: true, branchId: true, createdAt: true },
              orderBy: { code: "asc" },
            }),
            tx.foodSafetyRecord.findMany({
              where: {
                organizationId: org,
                branchId: { in: ids },
                type: "TEMPERATURE",
                recordedAt: { gte: new Date(earliest) },
              },
              select: { checkpointId: true, branchId: true, recordedAt: true },
            }),
          ]);
          return { checkpoints, records };
        })
      : { checkpoints: [], records: [] };
  count();
  const equipment = (await listEquipment(ctx)).filter((e) => ids.includes(e.branchId));
  count();
  const compliance = await branchCompliance(ctx, { days: 30 });
  count();

  for (const b of branches) {
    const t = today(b);
    // Corrective actions past due, per non-conformance.
    const late = new Map<string, { number: string; count: number; id: string }>();
    for (const a of data.actions)
      if (a.nonConformance.branchId === b.id && a.dueOn && day(a.dueOn) < t) {
        const k = a.nonConformance.id;
        const e = late.get(k) ?? { number: a.nonConformance.number, count: 0, id: k };
        e.count += 1;
        late.set(k, e);
      }
    for (const nc of late.values())
      findings.push({
        severity: "WARNING",
        code: "ACTIONS_OVERDUE",
        params: { branch: b.code, nc: nc.number, count: nc.count },
        link: `food-safety/non-conformances/${nc.id}`,
        branchId: b.id,
      });
    for (const nc of data.ncs.filter((n) => n.branchId === b.id))
      findings.push({
        severity: nc.severity === "CRITICAL" ? "CRITICAL" : "WARNING",
        code: "NC_OPEN",
        params: { branch: b.code, nc: nc.number, severity: nc.severity, since: day(nc.raisedAt) },
        link: `food-safety/non-conformances/${nc.id}`,
        branchId: b.id,
      });
    for (const e of equipment.filter((x) => x.branchId === b.id)) {
      if (e.calibrationState === "OVERDUE") {
        findings.push({
          severity: e.status === "ACTIVE" ? "WARNING" : "INFO",
          code: "CALIBRATION_OVERDUE",
          params: { branch: b.code, equipment: e.code },
          link: `food-safety/equipment/${e.id}`,
          branchId: b.id,
        });
        if (e.status === "ACTIVE")
          proposals.push({
            kind: "RAISE_NC",
            title: `${b.code} · ${e.code}`,
            detail: {
              branch: b.code,
              severity: "MEDIUM",
              reason: "CALIBRATION_OVERDUE",
              equipment: e.code,
              equipmentName: e.name,
            },
            branchId: b.id,
            entityType: "equipment",
            entityId: e.id,
          });
      }
      if (e.maintenanceState === "OVERDUE")
        findings.push({
          severity: "INFO",
          code: "MAINTENANCE_OVERDUE",
          params: { branch: b.code, equipment: e.code },
          link: `food-safety/equipment/${e.id}`,
          branchId: b.id,
        });
    }
    // Stock past or near its expiry date, available to use.
    const soon = addDays(t, settings.expiringWithinDays);
    const byLot = new Map<
      string,
      { sku: string; lot: string; expires: string; warehouses: Set<string>; quantity: string[] }
    >();
    for (const s of data.stock) {
      if (s.warehouse.branchId !== b.id || !s.lot?.expiresOn) continue;
      const expires = day(s.lot.expiresOn);
      if (expires > soon) continue;
      const e = byLot.get(s.lot.id) ?? {
        sku: s.product.sku,
        lot: s.lot.lotCode,
        expires,
        warehouses: new Set<string>(),
        quantity: [],
      };
      e.warehouses.add(s.warehouse.code);
      e.quantity.push(`${s.onHandQuantity.toString()} ${s.product.baseUom.code}`);
      byLot.set(s.lot.id, e);
    }
    for (const [lotId, l] of byLot) {
      const expired = l.expires < t;
      findings.push({
        severity: expired ? "CRITICAL" : "INFO",
        code: expired ? "EXPIRED_STOCK" : "EXPIRING_STOCK",
        params: {
          branch: b.code,
          sku: l.sku,
          lot: l.lot,
          date: l.expires,
          warehouses: [...l.warehouses].join(", "),
        },
        link: "inventory",
        branchId: b.id,
      });
      if (expired)
        proposals.push({
          kind: "RAISE_NC",
          title: `${b.code} · ${l.sku} · ${l.lot}`,
          detail: {
            branch: b.code,
            severity: "HIGH",
            reason: "EXPIRED_STOCK",
            sku: l.sku,
            lot: l.lot,
            expiredOn: l.expires,
            warehouses: [...l.warehouses].join(", "),
            quantity: l.quantity.join(" + "),
          },
          branchId: b.id,
          entityType: "inventory_lot",
          entityId: lotId,
        });
    }
    // Checkpoints with fewer readings yesterday than expected (ADR-285).
    const w = windows.get(b.id)!;
    const short = readings.checkpoints
      .filter((c) => c.branchId === b.id && c.createdAt < w.from)
      .map((c) => ({
        code: c.code,
        taken: readings.records.filter(
          (r) => r.checkpointId === c.id && r.recordedAt >= w.from && r.recordedAt < w.to,
        ).length,
      }))
      .filter((c) => c.taken < settings.readingsPerDay);
    if (short.length) {
      const list = short.map((c) => `${c.code} (${c.taken}/${settings.readingsPerDay})`).join(", ");
      findings.push({
        severity: "WARNING",
        code: "READINGS_MISSED",
        params: { branch: b.code, date: w.yesterday, count: short.length, checkpoints: list },
        link: "food-safety/records",
        branchId: b.id,
      });
      proposals.push({
        kind: "FOLLOW_UP",
        title: `${b.code} · ${w.yesterday} · ${short.length} checkpoint(s) short of readings`.slice(
          0,
          200,
        ),
        detail: {
          agentKind: "FOOD_SAFETY",
          branch: b.code,
          date: w.yesterday,
          nextStep: {
            kind: "CHECK",
            title: {
              en: `Temperature readings missing at ${b.code} on ${w.yesterday}`,
              ar: `قراءات حرارة ناقصة في ${b.code} يوم ${w.yesterday}`,
            },
            body: {
              en: `Fewer readings than the ${settings.readingsPerDay} a day expected: ${list}. If they were written on paper, enter them from the paper log — upload the temperature log, or read a photo of it, on Catalog → Import. If they were not taken, find out why and make sure the checks are done today.`,
              ar: `قراءات أقل من ${settings.readingsPerDay} يوميًا المتوقعة: ${list}. إن كُتبت على الورق فأدخلها من السجل الورقي — ارفع سجل الحرارة أو اقرأ صورة له في الدليل ← الاستيراد. وإن لم تُؤخذ فاعرف السبب وتأكد من إجراء الفحوص اليوم.`,
            },
          },
        },
        branchId: b.id,
        // One open follow-up per branch.
        entityType: "branch_readings",
        entityId: b.id,
      });
    }
    const score = compliance.branches.find((x) => x.branch.id === b.id)?.overall ?? null;
    if (score !== null && score < settings.complianceBelowPercent)
      findings.push({
        severity: "WARNING",
        code: "LOW_COMPLIANCE",
        params: { branch: b.code, score, threshold: settings.complianceBelowPercent },
        link: "food-safety/compliance",
        branchId: b.id,
      });
  }
  const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    summary: { branches: branches.length, findings: findings.length, proposals: proposals.length },
    findings,
    proposals,
  };
}
