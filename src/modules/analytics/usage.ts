import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { isCalendarDate } from "@/lib/dates";
import { Decimal } from "@/lib/decimal";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { currencyConverter, warehouseCurrencies } from "@/modules/fx/service";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden, validationFailed } from "@/server/errors";
import { addDays } from "@/modules/inventory/rules";
import { usageFigures, usageFlags, type UsageFlag, type UsageInput } from "./usage-rules";

/**
 * Theoretical against actual usage (DECISIONS.md ADR-269), per warehouse and
 * product over a period of the organization's calendar, from the stock
 * ledger: what sales (by recipe), production and customer deliveries used,
 * plus open POS shortfalls, against what recorded waste, count differences
 * and manual adjustments add. Reversals count with the movement they
 * reverse. Values are in each warehouse's company currency, converted into
 * the report currency at the period's average rate, as the stock report
 * (ADR-106). Needs `inventory.valuation.view` at the warehouse.
 */

const dec = (v: { toString(): string } | null | undefined) => new Decimal(v?.toString() ?? "0");

const periodSchema = z
  .object({
    from: z.string().refine(isCalendarDate, { error: "invalidDate" }),
    to: z.string().refine(isCalendarDate, { error: "invalidDate" }),
  })
  .refine((p) => p.from <= p.to, { error: "invalidPeriod", path: ["to"] });

export const canSeeUsage = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "inventory.valuation.view");

type Part = Exclude<keyof UsageInput, "shortfall">;

export async function usageReport(
  ctx: TenantContext,
  rawPeriod: unknown,
  filters: { companyId?: string; warehouseId?: string } = {},
) {
  if (!canSeeUsage(ctx)) throw forbidden();
  const p = periodSchema.safeParse(rawPeriod);
  if (!p.success) throw validationFailed(p.error);
  const period = p.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const scope = accessibleScope(ctx.grants, "inventory.valuation.view");
    const warehouses = await tx.warehouse.findMany({
      where: {
        organizationId: ctx.organizationId,
        ...(filters.companyId ? { branch: { companyId: filters.companyId } } : {}),
        ...(filters.warehouseId ? { id: filters.warehouseId } : {}),
        ...(scope.all
          ? {}
          : { OR: [{ branchId: { in: scope.branchIds } }, { id: { in: scope.warehouseIds } }] }),
      },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    });
    const ids = warehouses.map((w) => w.id);
    const currency =
      (filters.companyId
        ? (
            await tx.company.findFirst({
              where: { organizationId: ctx.organizationId, id: filters.companyId },
              select: { currency: true },
            })
          )?.currency
        : undefined) ?? ctx.groupCurrency;
    const conv = await currencyConverter(tx, ctx, {
      to: currency,
      date: period.to,
      from: period.from,
    });
    const currencies = await warehouseCurrencies(tx, ctx, ids);

    // Ledger movements in the period, by what they were (a reversal as what it reverses).
    const rows = ids.length
      ? await tx.$queryRaw<
          Array<{
            warehouse_id: string;
            product_id: string;
            part: Part;
            quantity: Prisma.Decimal;
            value: Prisma.Decimal;
          }>
        >`
          SELECT e.warehouse_id, e.product_id,
            CASE
              WHEN k.t = 'CONSUMPTION' AND k.r = 'PRODUCTION' THEN 'production'
              WHEN k.t = 'CONSUMPTION' THEN 'sold'
              WHEN k.t = 'CUSTOMER_DELIVERY' THEN 'delivered'
              WHEN k.t = 'WRITE_OFF' THEN 'waste'
              WHEN k.t = 'COUNT_ADJUSTMENT' THEN 'countLoss'
              ELSE 'adjusted'
            END AS part,
            -SUM(e.quantity_delta) AS quantity,
            -SUM(e.value_delta) AS value
          FROM inventory_ledger_entries e
          JOIN warehouses w ON w.id = e.warehouse_id
          JOIN branches b ON b.id = w.branch_id
          LEFT JOIN inventory_ledger_entries o ON o.id = e.reverses_entry_id
          CROSS JOIN LATERAL (
            SELECT
              (CASE WHEN e.movement_type = 'REVERSAL' THEN o.movement_type ELSE e.movement_type END)::text AS t,
              CASE WHEN e.movement_type = 'REVERSAL' THEN o.reason_code ELSE e.reason_code END AS r,
              (e.occurred_at AT TIME ZONE coalesce(b.time_zone, ${ctx.timeZone}))::date AS d
          ) k
          WHERE e.organization_id = ${ctx.organizationId}::uuid
            AND e.warehouse_id = ANY(${ids}::uuid[])
            AND k.d BETWEEN ${period.from}::date AND ${period.to}::date
            AND k.t IN ('CONSUMPTION', 'CUSTOMER_DELIVERY', 'WRITE_OFF', 'COUNT_ADJUSTMENT', 'ADJUSTMENT')
          GROUP BY 1, 2, 3`
      : [];

    // POS sales the stock could not cover, still open (ADR-059).
    const start = zonedInstant(period.from, "00:00", ctx.timeZone);
    const end = zonedInstant(addDays(period.to, 1), "00:00", ctx.timeZone);
    const shortfalls = ids.length
      ? await tx.posConsumptionShortfall.groupBy({
          by: ["warehouseId", "productId"],
          where: {
            organizationId: ctx.organizationId,
            warehouseId: { in: ids },
            status: "OPEN",
            createdAt: { gte: start, lt: end },
          },
          _sum: { quantity: true },
        })
      : [];

    // What was counted in a count posted in the period.
    const counted = ids.length
      ? await tx.stockCountLine.findMany({
          where: {
            organizationId: ctx.organizationId,
            countedQuantity: { not: null },
            count: {
              warehouseId: { in: ids },
              status: "POSTED",
              postedAt: { gte: start, lt: end },
            },
          },
          select: { productId: true, count: { select: { warehouseId: true, postedAt: true } } },
        })
      : [];
    const lastCount = new Map<string, Date>();
    for (const c of counted) {
      const k = `${c.count.warehouseId}|${c.productId}`;
      const at = c.count.postedAt!;
      if (!lastCount.get(k) || lastCount.get(k)! < at) lastCount.set(k, at);
    }

    type Acc = { input: UsageInput; values: Record<Part, Decimal> };
    const zero = () => new Decimal(0);
    const acc = new Map<string, Acc>();
    const get = (w: string, prod: string) => {
      const k = `${w}|${prod}`;
      let a = acc.get(k);
      if (!a) {
        a = {
          input: {
            sold: zero(),
            production: zero(),
            delivered: zero(),
            shortfall: zero(),
            waste: zero(),
            countLoss: zero(),
            adjusted: zero(),
          },
          values: {
            sold: zero(),
            production: zero(),
            delivered: zero(),
            waste: zero(),
            countLoss: zero(),
            adjusted: zero(),
          },
        };
        acc.set(k, a);
      }
      return a;
    };
    for (const r of rows) {
      const a = get(r.warehouse_id, r.product_id);
      a.input[r.part] = a.input[r.part].plus(dec(r.quantity));
      const value = await conv.convert(dec(r.value), currencies.get(r.warehouse_id)!);
      // A currency without a usable rate is left out of the money, and named (missingRates).
      if (value) a.values[r.part] = a.values[r.part].plus(value);
    }
    for (const s of shortfalls) {
      const a = get(s.warehouseId, s.productId);
      a.input.shortfall = a.input.shortfall.plus(dec(s._sum.quantity));
    }

    const productIds = [...new Set([...acc.keys()].map((k) => k.split("|")[1]!))];
    const products = productIds.length
      ? await tx.product.findMany({
          where: { organizationId: ctx.organizationId, id: { in: productIds } },
          select: {
            id: true,
            sku: true,
            nameEn: true,
            nameAr: true,
            baseUom: { select: { code: true } },
          },
        })
      : [];
    const productOf = new Map(products.map((x) => [x.id, x]));
    const warehouseOf = new Map(warehouses.map((w) => [w.id, w]));

    const lines = [...acc.entries()]
      .map(([k, a]) => {
        const [warehouseId, productId] = k.split("|") as [string, string];
        const q = usageFigures(a.input);
        const v = a.values;
        const value = {
          theoretical: v.sold.plus(v.production).plus(v.delivered),
          waste: v.waste,
          unexplained: v.countLoss.plus(v.adjusted),
        };
        const countedAt = lastCount.get(k) ?? null;
        return {
          warehouse: warehouseOf.get(warehouseId)!,
          product: productOf.get(productId)!,
          quantities: { ...a.input, ...q },
          value: {
            ...value,
            variance: value.waste.plus(value.unexplained),
            actual: value.theoretical.plus(value.waste).plus(value.unexplained),
          },
          lastCountedAt: countedAt,
          flags: usageFlags(q, countedAt !== null) as UsageFlag[],
        };
      })
      .filter((l) => l.product)
      // Biggest unexplained loss in money first.
      .sort(
        (a, b) =>
          b.value.unexplained.comparedTo(a.value.unexplained) ||
          b.value.variance.comparedTo(a.value.variance) ||
          a.warehouse.code.localeCompare(b.warehouse.code) ||
          a.product.sku.localeCompare(b.product.sku),
      );

    const total = lines.reduce(
      (t, l) => ({
        theoretical: t.theoretical.plus(l.value.theoretical),
        waste: t.waste.plus(l.value.waste),
        unexplained: t.unexplained.plus(l.value.unexplained),
      }),
      { theoretical: zero(), waste: zero(), unexplained: zero() },
    );
    const variance = total.waste.plus(total.unexplained);
    return {
      period,
      currency,
      missingRates: conv.missing(),
      warehouses,
      total: {
        ...total,
        variance,
        actual: total.theoretical.plus(variance),
        variancePercent: total.theoretical.gt(0)
          ? variance.div(total.theoretical).times(100)
          : null,
      },
      notCounted: lines.filter((l) => l.flags.includes("NOT_COUNTED")).length,
      lines,
    };
  });
}

export async function exportUsageCsv(
  ctx: TenantContext,
  rawPeriod: unknown,
  filters: { companyId?: string; warehouseId?: string } = {},
) {
  const r = await usageReport(ctx, rawPeriod, filters);
  const q = (v: Decimal) => v.toFixed();
  const m = (v: Decimal) => v.toFixed(2);
  return toCsv(
    [
      "warehouse",
      "sku",
      "product",
      "unit",
      "sold",
      "production",
      "delivered",
      "shortfall",
      "theoretical",
      "waste",
      "count differences",
      "adjustments",
      "actual",
      "variance",
      "variance %",
      `theoretical (${r.currency})`,
      `waste (${r.currency})`,
      `unexplained (${r.currency})`,
      `variance (${r.currency})`,
      "last counted",
      "flags",
    ],
    r.lines.map((l) => [
      l.warehouse.code,
      l.product.sku,
      l.product.nameEn,
      l.product.baseUom.code,
      q(l.quantities.sold),
      q(l.quantities.production),
      q(l.quantities.delivered),
      q(l.quantities.shortfall),
      q(l.quantities.theoretical),
      q(l.quantities.waste),
      q(l.quantities.countLoss),
      q(l.quantities.adjusted),
      q(l.quantities.actual),
      q(l.quantities.variance),
      l.quantities.variancePercent?.toFixed(1) ?? "",
      m(l.value.theoretical),
      m(l.value.waste),
      m(l.value.unexplained),
      m(l.value.variance),
      l.lastCountedAt ? l.lastCountedAt.toISOString().slice(0, 10) : "",
      l.flags.join(" "),
    ]),
  );
}
