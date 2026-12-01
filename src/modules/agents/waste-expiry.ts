import "server-only";
import { Decimal, roundMoney, roundQuantity } from "@/lib/decimal";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { warehouseCurrencies } from "@/modules/fx/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import type { Finding, WasteExpirySettings } from "./rules";
import {
  daysToExpiry,
  expirySurplus,
  transferTarget,
  wasteAboveNormal,
} from "./waste-expiry-rules";

/**
 * The waste & expiry agent (DECISIONS.md ADR-177). Per warehouse the agent's
 * person may see stock values for:
 * - lots expiring within the horizon where more is on hand than the warehouse
 *   uses before the expiry day (average daily usage over the usage window:
 *   recipe and POS consumption and customer deliveries, net of reversals, as
 *   ADR-106 counts usage); when another warehouse with the same currency uses
 *   the product and could take some of it in time, a transfer is proposed —
 *   approving makes a draft shipment for a person to dispatch;
 * - products whose write-offs in the last 7 days are above their weekly
 *   average of the 8 weeks before by the set percent, from the set value.
 * Expired stock is the food safety agent's (ADR-142) and is not repeated here.
 * Amounts are in each warehouse's currency.
 */

const dec = (v: { toString(): string } | null | undefined) => new Decimal(v ? v.toString() : 0);
const WEEK_MS = 7 * 86_400_000;
const EARLIER_WEEKS = 8;
const MAX_FINDINGS = 30;

export function canRunWasteExpiry(ctx: TenantContext) {
  return holdsAnyGrant(ctx.grants, "inventory.valuation.view");
}

export async function runWasteExpiry(
  ctx: TenantContext,
  settings: WasteExpirySettings,
  count: () => void,
  now = new Date(),
) {
  const org = ctx.organizationId;
  const scope = accessibleScope(ctx.grants, "inventory.valuation.view");
  const today = businessDate(ctx.timeZone, now);
  const horizonEnd = addDays(today, settings.horizonDays - 1);
  return withTenantTx(org, async (tx) => {
    const warehouses = await tx.warehouse.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        ...(scope.all
          ? {}
          : { OR: [{ branchId: { in: scope.branchIds } }, { id: { in: scope.warehouseIds } }] }),
        ...(settings.warehouseIds.length ? { id: { in: settings.warehouseIds } } : {}),
      },
      select: { id: true, code: true, branchId: true },
      orderBy: { code: "asc" },
    });
    const ids = warehouses.map((w) => w.id);
    const findings: Finding[] = [];
    const proposals: NewProposal[] = [];
    if (ids.length === 0)
      return {
        summary: { warehouses: 0, atRisk: 0, transfers: 0, wasteAlerts: 0 },
        findings,
        proposals,
      };
    const currency = await warehouseCurrencies(tx, ctx, ids);
    // Transfers may go to any active warehouse in the organization the person can see.
    const allWarehouses = await tx.warehouse.findMany({
      where: { organizationId: org, archivedAt: null },
      select: { id: true, code: true, branchId: true },
    });
    const allCurrency = await warehouseCurrencies(
      tx,
      ctx,
      allWarehouses.map((w) => w.id),
    );
    const code = new Map(allWarehouses.map((w) => [w.id, w.code]));

    // Average daily usage per warehouse and product (ADR-106 usage).
    const since = new Date(now.getTime() - settings.usageDays * 86_400_000);
    const usage = await tx.$queryRaw<
      Array<{ warehouse_id: string; product_id: string; used: unknown }>
    >`
      SELECT e.warehouse_id, e.product_id, -SUM(e.quantity_delta) AS used
      FROM inventory_ledger_entries e
      LEFT JOIN inventory_ledger_entries o ON o.id = e.reverses_entry_id
      WHERE e.organization_id = ${org}::uuid AND e.occurred_at >= ${since}
        AND (e.movement_type::text IN ('CONSUMPTION', 'CUSTOMER_DELIVERY')
          OR (e.movement_type::text = 'REVERSAL'
              AND o.movement_type::text IN ('CONSUMPTION', 'CUSTOMER_DELIVERY')))
      GROUP BY 1, 2`;
    count();
    const daily = new Map<string, Decimal>();
    for (const u of usage) {
      const used = dec(u.used as never);
      if (used.gt(0))
        daily.set(`${u.warehouse_id}:${u.product_id}`, used.dividedBy(settings.usageDays));
    }

    // Usable stock now: lots expiring within the horizon, and totals per warehouse and product.
    const balances = await tx.stockBalance.findMany({
      where: {
        organizationId: org,
        stockStatus: "AVAILABLE",
        onHandQuantity: { gt: 0 },
        OR: [{ lotId: null }, { lot: { recallHold: false } }],
      },
      select: {
        id: true,
        warehouseId: true,
        productId: true,
        onHandQuantity: true,
        reservedQuantity: true,
        lot: { select: { id: true, lotCode: true, expiresOn: true } },
        product: {
          select: { sku: true, nameEn: true, baseUomId: true, baseUom: { select: { code: true } } },
        },
      },
    });
    count();
    const usable = balances.filter(
      (b) => !b.lot?.expiresOn || b.lot.expiresOn.toISOString().slice(0, 10) >= today,
    );
    const onHand = new Map<string, Decimal>();
    for (const b of usable) {
      const k = `${b.warehouseId}:${b.productId}`;
      onHand.set(k, (onHand.get(k) ?? new Decimal(0)).plus(dec(b.onHandQuantity)));
    }
    const valuations = await tx.stockValuation.findMany({
      where: { organizationId: org, warehouseId: { in: ids } },
      select: { warehouseId: true, productId: true, averageUnitCost: true },
    });
    const unitCost = new Map(
      valuations.map((v) => [`${v.warehouseId}:${v.productId}`, v.averageUnitCost]),
    );

    // Lots at risk: grouped per warehouse and lot, keeping the largest bucket to ship from.
    const lots = new Map<
      string,
      { b: (typeof usable)[number]; quantity: Decimal; available: Decimal }
    >();
    for (const b of usable) {
      if (!ids.includes(b.warehouseId) || !b.lot?.expiresOn) continue;
      const expires = b.lot.expiresOn.toISOString().slice(0, 10);
      if (expires > horizonEnd) continue;
      const k = `${b.warehouseId}:${b.lot.id}`;
      const available = dec(b.onHandQuantity).minus(dec(b.reservedQuantity));
      const e = lots.get(k);
      if (!e) lots.set(k, { b, quantity: dec(b.onHandQuantity), available });
      else {
        e.quantity = e.quantity.plus(dec(b.onHandQuantity));
        if (available.gt(e.available)) Object.assign(e, { b, available });
      }
    }
    const atRisk: Array<{ finding: Finding; value: Decimal; proposal?: NewProposal }> = [];
    for (const { b, quantity, available } of lots.values()) {
      const expires = b.lot!.expiresOn!.toISOString().slice(0, 10);
      const days = daysToExpiry(today, expires);
      const key = `${b.warehouseId}:${b.productId}`;
      // Usage draws on all usable stock of the product, oldest first: what this lot must cover.
      const productOnHand = onHand.get(key) ?? quantity;
      const surplusAll = expirySurplus({
        onHand: productOnHand,
        dailyUsage: daily.get(key) ?? new Decimal(0),
        days,
      });
      if (!surplusAll) continue;
      const surplus = roundQuantity(Decimal.min(surplusAll, quantity));
      const cur = currency.get(b.warehouseId) ?? ctx.baseCurrency;
      const value = roundMoney(surplus.times(dec(unitCost.get(key))));
      const params = {
        warehouse: code.get(b.warehouseId) ?? "",
        sku: b.product.sku,
        lot: b.lot!.lotCode,
        date: expires,
        days,
        quantity: `${surplus.toFixed()} ${b.product.baseUom.code}`,
        value: value.toFixed(2),
        currency: cur,
      };
      const finding: Finding = {
        severity: "WARNING",
        code: "AT_RISK_EXPIRY",
        params,
        link: "inventory",
        branchId: warehouses.find((w) => w.id === b.warehouseId)?.branchId,
      };
      const target = transferTarget(
        Decimal.min(surplus, available),
        allWarehouses
          .filter((w) => w.id !== b.warehouseId && allCurrency.get(w.id) === cur)
          .map((w) => ({
            warehouseId: w.id,
            dailyUsage: daily.get(`${w.id}:${b.productId}`) ?? new Decimal(0),
            onHand: onHand.get(`${w.id}:${b.productId}`) ?? new Decimal(0),
          })),
        days,
      );
      const qty = target ? roundQuantity(target.quantity) : null;
      const proposal: NewProposal | undefined =
        target && qty && qty.gt(0)
          ? {
              kind: "TRANSFER",
              title: `${params.warehouse} → ${code.get(target.warehouseId)} · ${b.product.sku} · ${params.lot}`,
              detail: {
                from: params.warehouse,
                to: code.get(target.warehouseId) ?? "",
                toWarehouseId: target.warehouseId,
                balanceId: b.id,
                uomId: b.product.baseUomId,
                sku: b.product.sku,
                name: b.product.nameEn,
                lot: params.lot,
                expiresOn: expires,
                quantity: qty.toFixed(),
                unit: b.product.baseUom.code,
                surplus: surplus.toFixed(),
                value: roundMoney(qty.times(dec(unitCost.get(key)))).toFixed(2),
                currency: cur,
              },
              warehouseId: b.warehouseId,
              branchId: finding.branchId,
              entityType: "inventory_lot",
              entityId: b.lot!.id,
            }
          : undefined;
      atRisk.push({ finding, value, proposal });
    }
    atRisk.sort((a, b) => b.value.comparedTo(a.value));
    for (const r of atRisk.slice(0, MAX_FINDINGS)) {
      findings.push(r.finding);
      if (r.proposal) proposals.push(r.proposal);
    }

    // Waste above normal: write-offs per product and week, the last 7 days against the 8 before.
    const wasteSince = new Date(now.getTime() - (EARLIER_WEEKS + 1) * WEEK_MS);
    const waste = await tx.$queryRaw<
      Array<{ warehouse_id: string; product_id: string; wk: number; value: unknown }>
    >`
      SELECT e.warehouse_id, e.product_id,
        floor(extract(epoch FROM (${now}::timestamptz - e.occurred_at)) / 604800)::int AS wk,
        -SUM(e.value_delta) AS value
      FROM inventory_ledger_entries e
      LEFT JOIN inventory_ledger_entries o ON o.id = e.reverses_entry_id
      WHERE e.organization_id = ${org}::uuid AND e.warehouse_id = ANY(${ids}::uuid[])
        AND e.occurred_at >= ${wasteSince} AND e.occurred_at <= ${now}
        AND (e.movement_type::text = 'WRITE_OFF'
          OR (e.movement_type::text = 'REVERSAL' AND o.movement_type::text = 'WRITE_OFF'))
      GROUP BY 1, 2, 3`;
    count();
    const weeks = new Map<string, Decimal[]>();
    for (const w of waste) {
      if (w.wk < 0 || w.wk > EARLIER_WEEKS) continue;
      const k = `${w.warehouse_id}:${w.product_id}`;
      const arr = weeks.get(k) ?? Array.from({ length: EARLIER_WEEKS + 1 }, () => new Decimal(0));
      arr[w.wk] = arr[w.wk].plus(dec(w.value as never));
      weeks.set(k, arr);
    }
    const products = await tx.product.findMany({
      where: {
        organizationId: org,
        id: { in: [...new Set([...weeks.keys()].map((k) => k.split(":")[1]))] },
      },
      select: { id: true, sku: true },
    });
    const sku = new Map(products.map((p) => [p.id, p.sku]));
    const alerts: Array<{ finding: Finding; value: Decimal }> = [];
    for (const [k, arr] of weeks) {
      const [warehouseId, productId] = k.split(":");
      const r = wasteAboveNormal({
        lastWeek: arr[0],
        earlierWeeks: arr.slice(1),
        increasePercent: settings.wasteIncreasePercent,
        minValue: new Decimal(settings.minWasteValue),
      });
      if (!r) continue;
      alerts.push({
        value: arr[0],
        finding: {
          severity: "WARNING",
          code: "WASTE_ABOVE_NORMAL",
          params: {
            warehouse: code.get(warehouseId) ?? "",
            sku: sku.get(productId) ?? "",
            value: roundMoney(arr[0]).toFixed(2),
            average: roundMoney(r.average).toFixed(2),
            currency: currency.get(warehouseId) ?? ctx.baseCurrency,
          },
          link: "reports/waste",
          branchId: warehouses.find((w) => w.id === warehouseId)?.branchId,
        },
      });
    }
    alerts.sort((a, b) => b.value.comparedTo(a.value));
    for (const a of alerts.slice(0, MAX_FINDINGS)) findings.push(a.finding);

    return {
      summary: {
        warehouses: warehouses.length,
        atRisk: atRisk.length,
        transfers: proposals.length,
        wasteAlerts: alerts.length,
      },
      findings,
      proposals,
    };
  });
}
