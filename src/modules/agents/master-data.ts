import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { conversionFactor, type UnitDef } from "@/modules/catalog/units";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { duplicateGroups, examples } from "./master-data-rules";
import type { NewProposal } from "./replenishment";
import type { Finding, MasterDataSettings } from "./rules";

/**
 * The master data quality agent (DECISIONS.md ADR-246), for whoever keeps
 * the catalog: after imports and day-to-day edits, it reports active
 * products that the other agents and reports cannot work with —
 *   - bought products (raw materials, packaging, consumables) with no
 *     priced item from an approved supplier;
 *   - supplier items in a unit that cannot be converted to the product's
 *     base unit (no product conversion, different dimension);
 *   - raw materials with no allergen statement at all (optional);
 *   - products without a category;
 * and proposes a look at each group of likely duplicates (DATA_FIX), which
 * a person merges, archives or keeps. It changes no product.
 */

export function canRunMasterData(ctx: TenantContext) {
  return hasPermission(ctx.grants, "catalog.manage");
}

/** At most this many duplicate groups become proposals per run. */
export const MAX_DUPLICATE_PROPOSALS = 20;

const BOUGHT = new Set(["RAW_MATERIAL", "PACKAGING", "CONSUMABLE"]);

export async function runMasterData(
  ctx: TenantContext,
  settings: MasterDataSettings,
  count: () => void,
) {
  const org = ctx.organizationId;
  const data = await withTenantTx(org, async (tx) => {
    const [products, sources, declared] = await Promise.all([
      tx.product.findMany({
        where: { organizationId: org, archivedAt: null },
        select: {
          id: true,
          sku: true,
          nameEn: true,
          nameAr: true,
          type: true,
          categoryId: true,
          baseUom: { select: { id: true, code: true, dimension: true, factorToBase: true } },
          conversions: { select: { uomId: true, factorToBase: true } },
        },
        orderBy: { sku: "asc" },
        take: 20_000,
      }),
      tx.supplierProduct.findMany({
        where: {
          organizationId: org,
          archivedAt: null,
          supplier: { archivedAt: null, status: "APPROVED" },
          product: { archivedAt: null },
        },
        select: {
          productId: true,
          lastUnitPrice: true,
          supplier: { select: { code: true } },
          purchaseUom: { select: { id: true, code: true, dimension: true, factorToBase: true } },
        },
      }),
      tx.allergenDeclaration.findMany({
        where: { organizationId: org, supersededAt: null },
        select: { productId: true },
        distinct: ["productId"],
      }),
    ]);
    return { products, sources, declared: new Set(declared.map((d) => d.productId)) };
  });
  count();

  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  const byId = new Map(data.products.map((p) => [p.id, p]));
  const unit = (u: { id: string; code: string; dimension: string; factorToBase: unknown }) =>
    ({
      id: u.id,
      code: u.code,
      dimension: u.dimension,
      factorToBase: u.factorToBase === null ? null : String(u.factorToBase),
    }) as UnitDef;

  // Bought products with no priced item from an approved supplier.
  const priced = new Set(
    data.sources.filter((s) => s.lastUnitPrice !== null).map((s) => s.productId),
  );
  const noPrice = data.products.filter((p) => BOUGHT.has(p.type) && !priced.has(p.id));
  if (noPrice.length)
    findings.push({
      severity: "WARNING",
      code: "PRODUCTS_NO_SUPPLIER_PRICE",
      params: { count: noPrice.length, examples: examples(noPrice.map((p) => p.sku)) },
      link: "catalog/products?gap=NO_SUPPLIER_PRICE",
    });

  // Supplier items whose unit cannot become the product's base unit.
  const badUnits = data.sources.filter((s) => {
    const p = byId.get(s.productId);
    if (!p) return false;
    try {
      conversionFactor(
        unit(s.purchaseUom),
        unit(p.baseUom),
        p.conversions.map((c) => ({ uomId: c.uomId, factorToBase: String(c.factorToBase) })),
      );
      return false;
    } catch {
      return true;
    }
  });
  if (badUnits.length)
    findings.push({
      severity: "WARNING",
      code: "UNIT_NOT_CONVERTIBLE",
      params: {
        count: badUnits.length,
        examples: examples(
          badUnits.map(
            (s) =>
              `${byId.get(s.productId)!.sku} (${s.supplier.code}: ${s.purchaseUom.code} → ${byId.get(s.productId)!.baseUom.code})`,
          ),
          3,
        ),
      },
      link: "catalog/products",
    });

  // Raw materials with no allergen statement at all.
  let noAllergens = 0;
  if (settings.checkAllergens) {
    const missing = data.products.filter(
      (p) => p.type === "RAW_MATERIAL" && !data.declared.has(p.id),
    );
    noAllergens = missing.length;
    if (missing.length)
      findings.push({
        severity: "WARNING",
        code: "PRODUCTS_NO_ALLERGENS",
        params: { count: missing.length, examples: examples(missing.map((p) => p.sku)) },
        link: "catalog/products?gap=NO_ALLERGENS",
      });
  }

  const noCategory = data.products.filter((p) => p.categoryId === null);
  if (noCategory.length)
    findings.push({
      severity: "INFO",
      code: "PRODUCTS_NO_CATEGORY",
      params: { count: noCategory.length, examples: examples(noCategory.map((p) => p.sku)) },
      link: "catalog/products?gap=NO_CATEGORY",
    });

  // Likely duplicates: one proposal per group for a person to look at.
  const groups = settings.proposeDuplicates ? duplicateGroups(data.products) : [];
  if (groups.length) {
    findings.push({
      severity: "INFO",
      code: "LIKELY_DUPLICATES",
      params: {
        count: groups.length,
        examples: groups
          .slice(0, 3)
          .map((g) => g.map((p) => p.sku).join(" = "))
          .join("; "),
      },
      link: "catalog/products",
    });
    for (const g of groups.slice(0, MAX_DUPLICATE_PROPOSALS))
      proposals.push({
        kind: "DATA_FIX",
        title: g.map((p) => p.sku).join(" · "),
        detail: {
          issue: "DUPLICATES",
          products: g.map((p) => ({ id: p.id, sku: p.sku, name: p.nameEn })),
        },
        // Keyed to the group's first product, so rejecting it twice pauses it (ADR-155).
        entityType: "product",
        entityId: g[0]!.id,
      });
  }

  return {
    summary: {
      products: data.products.length,
      noSupplierPrice: noPrice.length,
      unitsNotConvertible: badUnits.length,
      noAllergens,
      noCategory: noCategory.length,
      duplicateGroups: groups.length,
    },
    findings,
    proposals,
  };
}
