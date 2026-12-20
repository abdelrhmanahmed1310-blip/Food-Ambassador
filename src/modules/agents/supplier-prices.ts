import "server-only";
import { Decimal } from "@/lib/decimal";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { findProduct, quantityInBaseUnit } from "@/modules/catalog/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import type { Finding, SupplierPricesSettings } from "./rules";
import { cheaperSource, riseOverAverage, type PricedSource } from "./supplier-price-rules";

/**
 * The supplier prices agent (DECISIONS.md ADR-181), for whoever manages
 * suppliers across the organization:
 * - price rises: for each supplier and product received in the last 7 days,
 *   the latest posted receipt's price per base unit against the
 *   quantity-weighted average of its receipts in the 90 days before, in the
 *   receipts' currency; above the set percent it is reported;
 * - a cheaper supplier: among approved, active suppliers of a product with a
 *   price no older than the set age, compared per base unit and only in the
 *   preferred supplier's currency, the cheapest one if it saves at least the
 *   set percent; making it preferred is proposed, and a buyer decides.
 */

const DAY = 86_400_000;
const RECENT_DAYS = 7;
const AVERAGE_DAYS = 90;
const MAX = 30;

export function canRunSupplierPrices(ctx: TenantContext) {
  return hasPermission(ctx.grants, "suppliers.manage") && holdsAnyGrant(ctx.grants, "catalog.view");
}

export async function runSupplierPrices(
  ctx: TenantContext,
  settings: SupplierPricesSettings,
  count: () => void,
  now = new Date(),
) {
  const org = ctx.organizationId;
  return withTenantTx(org, async (tx) => {
    const findings: Finding[] = [];
    const proposals: NewProposal[] = [];

    // Price rises from posted receipts.
    const since = new Date(now.getTime() - (RECENT_DAYS + AVERAGE_DAYS) * DAY);
    const receipts = await tx.$queryRaw<
      Array<{
        supplier_id: string;
        product_id: string;
        received_at: Date;
        number: string;
        currency: string;
        unit_base: unknown;
        qty: unknown;
        warehouse_id: string;
        quantity: unknown;
        uom_id: string;
      }>
    >`
      SELECT r."supplier_id", l."product_id", r."received_at", r."number", r."currency",
        r."warehouse_id", l."accepted_quantity" AS quantity, l."uom_id",
        (l."accepted_quantity" * l."unit_price" / l."accepted_quantity_base") AS unit_base,
        l."accepted_quantity_base" AS qty
      FROM "goods_receipt_lines" l
      JOIN "goods_receipts" r ON r."organization_id" = l."organization_id" AND r."id" = l."receipt_id"
      WHERE l."organization_id" = ${org}::uuid AND r."status" = 'POSTED'
        AND l."accepted_quantity_base" > 0 AND r."received_at" >= ${since}
      ORDER BY r."received_at"`;
    count();
    const bySource = new Map<string, typeof receipts>();
    for (const r of receipts) {
      const k = `${r.supplier_id}:${r.product_id}:${r.currency}`;
      bySource.set(k, [...(bySource.get(k) ?? []), r]);
    }
    const ids = new Set<string>();
    const rises: Array<{
      value: Decimal;
      f: Omit<Finding, "params"> & {
        params: Record<string, string | number>;
        supplierId: string;
        productId: string;
      };
      ask: { warehouseId: string; quantity: string; uomId: string };
    }> = [];
    for (const list of bySource.values()) {
      const latest = list.at(-1)!;
      if (latest.received_at.getTime() < now.getTime() - RECENT_DAYS * DAY) continue;
      const from = latest.received_at.getTime() - AVERAGE_DAYS * DAY;
      const before = list.filter(
        (r) => r !== latest && r.received_at.getTime() >= from && r.number !== latest.number,
      );
      const qty = before.reduce((a, r) => a.plus(String(r.qty)), new Decimal(0));
      if (!qty.gt(0)) continue;
      const average = before
        .reduce(
          (a, r) => a.plus(new Decimal(String(r.unit_base)).times(String(r.qty))),
          new Decimal(0),
        )
        .dividedBy(qty);
      const unit = new Decimal(String(latest.unit_base));
      const rise = riseOverAverage(unit, average);
      if (!rise || rise.lte(settings.priceRisePercent)) continue;
      ids.add(latest.supplier_id).add(latest.product_id);
      rises.push({
        value: rise,
        f: {
          severity: "WARNING",
          code: "SUPPLIER_PRICE_RISE",
          params: {
            percent: rise.toFixed(1),
            latest: unit.toDecimalPlaces(4).toFixed(),
            average: average.toDecimalPlaces(4).toFixed(),
            currency: latest.currency,
            receipt: latest.number,
          },
          link: "suppliers",
          supplierId: latest.supplier_id,
          productId: latest.product_id,
        },
        // What the latest receipt brought in, to ask others to quote for (ADR-295).
        ask: {
          warehouseId: latest.warehouse_id,
          quantity: new Decimal(String(latest.quantity)).toDecimalPlaces(6).toFixed(),
          uomId: latest.uom_id,
        },
      });
    }

    // Approved sources with a recent price, per base unit.
    const fresh = new Date(now.getTime() - settings.priceAgeDays * DAY);
    const sources = await tx.supplierProduct.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        lastUnitPrice: { not: null },
        lastPriceAt: { gte: fresh },
        supplier: { archivedAt: null, status: "APPROVED" },
        product: { archivedAt: null },
      },
      select: {
        productId: true,
        supplierId: true,
        purchaseUomId: true,
        lastUnitPrice: true,
        preferred: true,
        supplier: { select: { code: true, name: true, currency: true } },
      },
    });
    count();
    const byProduct = new Map<string, typeof sources>();
    for (const s of sources) byProduct.set(s.productId, [...(byProduct.get(s.productId) ?? []), s]);
    const products = new Map<string, Awaited<ReturnType<typeof findProduct>>>();
    const product = async (id: string) => {
      if (!products.has(id)) products.set(id, await findProduct(tx, ctx, id));
      return products.get(id)!;
    };
    const switches: Array<{ value: Decimal; proposal: NewProposal; finding: Finding }> = [];
    for (const [productId, list] of byProduct) {
      if (list.length < 2 || !list.some((s) => s.preferred)) continue;
      const p = await product(productId);
      const priced: PricedSource[] = [];
      for (const s of list) {
        const perPurchase = await quantityInBaseUnit(tx, ctx, p, s.purchaseUomId, "1");
        if (!perPurchase.gt(0)) continue;
        priced.push({
          supplierId: s.supplierId,
          unitPrice: new Decimal(s.lastUnitPrice!.toString()).dividedBy(perPurchase),
          currency: s.supplier.currency ?? ctx.baseCurrency,
          preferred: s.preferred,
        });
      }
      const c = cheaperSource(priced, settings.switchSavingPercent);
      if (!c) continue;
      const of = (id: string) => list.find((s) => s.supplierId === id)!.supplier;
      const params = {
        sku: p.sku,
        from: of(c.from.supplierId).code,
        to: of(c.to.supplierId).code,
        fromPrice: c.from.unitPrice.toDecimalPlaces(4).toFixed(),
        toPrice: c.to.unitPrice.toDecimalPlaces(4).toFixed(),
        unit: p.baseUom.code,
        saving: c.savingPercent.toFixed(1),
        currency: c.from.currency,
      };
      switches.push({
        value: c.savingPercent,
        finding: {
          severity: "INFO",
          code: "CHEAPER_SUPPLIER",
          params,
          link: `catalog/products/${productId}`,
        },
        proposal: {
          kind: "SUPPLIER_SWITCH",
          title: `${p.sku} · ${params.from} → ${params.to}`,
          detail: {
            ...params,
            name: p.nameEn,
            productId,
            toSupplierId: c.to.supplierId,
            fromName: of(c.from.supplierId).name,
            toName: of(c.to.supplierId).name,
          },
          entityType: "product",
          entityId: productId,
        },
      });
    }

    // Names for the rises, then the findings, largest first.
    const [sup, prod] = await Promise.all([
      tx.supplier.findMany({
        where: { organizationId: org, id: { in: rises.map((r) => r.f.supplierId) } },
        select: { id: true, code: true },
      }),
      tx.product.findMany({
        where: { organizationId: org, id: { in: rises.map((r) => r.f.productId) } },
        select: { id: true, sku: true, baseUom: { select: { code: true } } },
      }),
    ]);
    rises.sort((a, b) => b.value.comparedTo(a.value));
    for (const r of rises.slice(0, MAX)) {
      const { supplierId, productId, ...f } = r.f;
      const pr = prod.find((x) => x.id === productId);
      findings.push({
        ...f,
        params: {
          ...f.params,
          supplier: sup.find((x) => x.id === supplierId)?.code ?? "",
          sku: pr?.sku ?? "",
          unit: pr?.baseUom.code ?? "",
        },
      });
    }
    switches.sort((a, b) => b.value.comparedTo(a.value));
    for (const s of switches.slice(0, MAX)) {
      findings.push(s.finding);
      proposals.push(s.proposal);
    }

    // Quotes from the others where a supplier's prices rose by more than the limit
    // (ADR-295): one draft request per raising supplier, for the warehouse of its largest
    // rise, to the other
    // approved suppliers of those products; products with a cheaper switch proposed
    // are left out.
    const switched = new Set(switches.map((x) => x.proposal.entityId));
    const groups = new Map<string, typeof rises>();
    if (settings.rfqRisePercent > 0)
      for (const r of rises) {
        if (r.value.lte(settings.rfqRisePercent) || switched.has(r.f.productId)) continue;
        const k = r.f.supplierId;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
    if (groups.size) {
      const others = await tx.supplierProduct.findMany({
        where: {
          organizationId: org,
          archivedAt: null,
          productId: { in: [...new Set(rises.map((r) => r.f.productId))] },
          supplier: { archivedAt: null, status: "APPROVED" },
        },
        select: { productId: true, supplierId: true, supplier: { select: { code: true } } },
      });
      const uoms = await tx.unitOfMeasure.findMany({
        where: { id: { in: [...new Set(rises.map((r) => r.ask.uomId))] } },
        select: { id: true, code: true },
      });
      let rfqs = 0;
      for (const [, list] of groups) {
        const supplierId = list[0]!.f.supplierId;
        const invite = new Map<string, string>();
        for (const o of others)
          if (o.supplierId !== supplierId && list.some((r) => r.f.productId === o.productId))
            invite.set(o.supplierId, o.supplier.code);
        if (invite.size === 0 || rfqs >= MAX) continue;
        rfqs++;
        const code = sup.find((x) => x.id === supplierId)?.code ?? "";
        proposals.push({
          kind: "RFQ",
          title: `${code} prices up · ask ${invite.size} other supplier(s) to quote`.slice(0, 200),
          detail: {
            agentKind: "SUPPLIER_PRICES",
            supplier: code,
            supplierId,
            lines: list.map((r) => ({
              productId: r.f.productId,
              sku: prod.find((x) => x.id === r.f.productId)?.sku ?? "",
              quantity: r.ask.quantity,
              uomId: r.ask.uomId,
              unit: uoms.find((u) => u.id === r.ask.uomId)?.code ?? "",
              percent: r.value.toFixed(1),
            })),
            invite: [...invite].map(([id, c]) => ({ supplierId: id, code: c })),
          },
          warehouseId: list[0]!.ask.warehouseId,
          // One open request per raising supplier (rises are sorted largest first).
          entityType: "supplier_rfq",
          entityId: supplierId,
        });
      }
    }
    return {
      summary: { priceRises: rises.length, cheaperSuppliers: switches.length },
      findings,
      proposals,
    };
  });
}
