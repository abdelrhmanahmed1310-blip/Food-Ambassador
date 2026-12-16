import "server-only";
import { toCsv } from "@/lib/csv";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { findProduct, loadUnits, quantityInBaseUnit } from "@/modules/catalog/service";
import {
  fileTooLarge,
  missingColumns,
  parseImport,
  rowErrors,
  type ImportResult,
  type RowError,
} from "@/modules/inventory/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { supplierProductSchema } from "./schemas";

/**
 * Supplier price lists by upload (DECISIONS.md ADR-274): what each supplier
 * sells a product as — purchase unit, price, item code, lead time, minimum
 * order, preferred — many products and suppliers in one file. Unlike the
 * product import, a row for a product the supplier already sells UPDATES it:
 * a price list is a change by nature. An empty optional cell keeps what is
 * there. All rows are checked first and nothing is saved unless all are
 * valid. Needs suppliers.manage (and catalog.view, as on the supplier page).
 */

export const MAX_PRICE_ROWS = 2000;

export const PRICE_LIST_TEMPLATE = toCsv(
  [
    "supplier_code",
    "sku",
    "purchase_unit",
    "price",
    "supplier_sku",
    "lead_time_days",
    "min_order_quantity",
    "preferred",
  ],
  [
    ["MILL", "FLOUR", "kg", "4.25", "FL-55", "2", "50", "yes"],
    ["FARM", "TOMATO", "kg", "6.10", "", "1", "", ""],
  ],
);

const COLUMNS: Record<string, string> = {
  productId: "sku",
  purchaseUomId: "purchase_unit",
  supplierSku: "supplier_sku",
  lastUnitPrice: "price",
  leadTimeDays: "lead_time_days",
  minOrderQuantity: "min_order_quantity",
  preferred: "preferred",
};

const YES = new Set(["yes", "y", "true", "1", "نعم"]);
const NO = new Set(["no", "n", "false", "0", "لا"]);

export interface PriceListResult extends ImportResult {
  created: number;
  updated: number;
}

const failed = (r: ImportResult): PriceListResult => ({ ...r, created: 0, updated: 0 });

export async function importPriceList(ctx: TenantContext, text: string): Promise<PriceListResult> {
  assertPermission(ctx.grants, "suppliers.manage");
  assertPermission(ctx.grants, "catalog.view");
  const parsed = parseImport(text);
  if (!parsed)
    return failed({
      ok: false,
      imported: 0,
      errors: [{ row: 0, column: "", message: "csvMalformed" }],
    });
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_PRICE_ROWS)
    return failed(fileTooLarge(records.length));
  const missing = missingColumns(headers, ["supplier_code", "sku", "purchase_unit", "price"]);
  if (missing) return failed(missing);

  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const units = await loadUnits(tx, ctx);
    const unitByCode = new Map(units.map((u) => [u.code.toLowerCase(), u.id]));
    const unitCodes = [...unitByCode.keys()].sort().slice(0, 25);
    const suppliers = new Map(
      (
        await tx.supplier.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true, status: true },
        })
      ).map((s) => [s.code.toUpperCase(), s]),
    );
    const products = new Map(
      (
        await tx.product.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, sku: true, baseUomId: true },
        })
      ).map((p) => [p.sku.toUpperCase(), p]),
    );
    const existing = new Map(
      (
        await tx.supplierProduct.findMany({
          where: { organizationId: org },
          select: {
            id: true,
            supplierId: true,
            productId: true,
            purchaseUomId: true,
            supplierSku: true,
            lastUnitPrice: true,
            leadTimeDays: true,
            minOrderQuantity: true,
            preferred: true,
            archivedAt: true,
          },
        })
      ).map((r) => [`${r.supplierId}:${r.productId}`, r]),
    );

    const loaded = new Map<string, Awaited<ReturnType<typeof findProduct>>>();
    const errors: RowError[] = [];
    const seen = new Map<string, number>();
    const preferredFor = new Map<string, number>();
    const rows: Array<{
      supplierId: string;
      productId: string;
      data: {
        purchaseUomId: string;
        supplierSku: string | null;
        lastUnitPrice: string;
        leadTimeDays: number | null;
        minOrderQuantity: string | null;
        preferred: boolean;
      };
      makePreferred: boolean;
      priceChanged: boolean;
      before: (typeof existing extends Map<string, infer V> ? V : never) | undefined;
    }> = [];

    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const supplier = suppliers.get((r.supplier_code ?? "").trim().toUpperCase());
      const product = products.get((r.sku ?? "").trim().toUpperCase());
      const unitCell = (r.purchase_unit ?? "").trim();
      const uomId = unitByCode.get(unitCell.toLowerCase());
      if (!supplier) errors.push({ row, column: "supplier_code", message: "unknownSupplier" });
      if (!product) errors.push({ row, column: "sku", message: "unknownSku" });
      if (!uomId)
        errors.push({
          row,
          column: "purchase_unit",
          message: "csvUnknownUnit",
          value: unitCell,
          allowed: unitCodes,
        });
      const preferredCell = (r.preferred ?? "").trim().toLowerCase();
      const preferred = YES.has(preferredCell) ? true : NO.has(preferredCell) ? false : null;
      if (preferredCell && preferred === null)
        errors.push({
          row,
          column: "preferred",
          message: "csvInvalidChoice",
          value: r.preferred ?? "",
          allowed: ["yes", "no"],
        });
      if (!supplier || !product || !uomId) continue;

      const key = `${supplier.id}:${product.id}`;
      if (seen.has(key)) {
        errors.push({ row, column: "sku", message: "priceRowDuplicateInFile" });
        continue;
      }
      seen.set(key, row);
      const before = existing.get(key);
      const live = before && !before.archivedAt ? before : undefined;
      // An empty optional cell keeps what the supplier product has.
      const cell = (name: string) => {
        const v = (r[name] ?? "").trim();
        return v === "" ? undefined : v;
      };
      const input = supplierProductSchema.safeParse({
        productId: product.id,
        purchaseUomId: uomId,
        supplierSku: cell("supplier_sku") ?? live?.supplierSku ?? undefined,
        lastUnitPrice: cell("price") ?? "",
        leadTimeDays: cell("lead_time_days") ?? live?.leadTimeDays?.toString() ?? undefined,
        minOrderQuantity:
          cell("min_order_quantity") ?? live?.minOrderQuantity?.toString() ?? undefined,
        preferred: String(preferred ?? live?.preferred ?? false),
      });
      if (!input.success) {
        for (const issue of input.error.issues)
          errors.push({
            row,
            column: COLUMNS[String(issue.path[0])] ?? String(issue.path[0]),
            message: issue.message,
          });
        continue;
      }
      const price = input.data.lastUnitPrice;
      if (!price) {
        errors.push({ row, column: "price", message: "required" });
        continue;
      }
      try {
        // The purchase unit must convert to the product's base unit.
        let full = loaded.get(product.id);
        if (!full) loaded.set(product.id, (full = await findProduct(tx, ctx, product.id)));
        await quantityInBaseUnit(tx, ctx, full, uomId, "1");
      } catch (error) {
        errors.push(
          ...rowErrors(row, error, (p) => COLUMNS[p] ?? "purchase_unit").map((e) => ({
            ...e,
            column: e.column || "purchase_unit",
          })),
        );
        continue;
      }
      if (preferred === true) {
        if (supplier.status !== "APPROVED") {
          errors.push({ row, column: "preferred", message: "SUPPLIER_NOT_APPROVED" });
          continue;
        }
        if (preferredFor.has(product.id)) {
          errors.push({ row, column: "preferred", message: "preferredTwiceInFile" });
          continue;
        }
        preferredFor.set(product.id, row);
      }
      const d = input.data;
      rows.push({
        supplierId: supplier.id,
        productId: product.id,
        data: {
          purchaseUomId: d.purchaseUomId,
          supplierSku: d.supplierSku ?? null,
          lastUnitPrice: price,
          leadTimeDays: d.leadTimeDays ?? null,
          minOrderQuantity: d.minOrderQuantity ?? null,
          preferred: d.preferred,
        },
        makePreferred: preferred === true,
        priceChanged: !live?.lastUnitPrice || !live.lastUnitPrice.equals(price),
        before,
      });
    }
    errors.sort((a, b) => a.row - b.row);
    if (errors.length > 0) return { ok: false, imported: 0, created: 0, updated: 0, errors };

    const now = new Date();
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const data = {
        ...r.data,
        archivedAt: null,
        ...(r.priceChanged ? { lastPriceAt: now } : {}),
      };
      if (r.before) {
        await tx.supplierProduct.update({ where: { id: r.before.id }, data });
        updated += 1;
      } else {
        await tx.supplierProduct.create({
          data: {
            ...data,
            organizationId: org,
            supplierId: r.supplierId,
            productId: r.productId,
            lastPriceAt: now,
          },
        });
        created += 1;
      }
    }
    // One preferred supplier per product (ADR-181): the others lose it.
    const preferredProducts = rows.filter((r) => r.makePreferred);
    for (const r of preferredProducts)
      await tx.supplierProduct.updateMany({
        where: {
          organizationId: org,
          productId: r.productId,
          preferred: true,
          NOT: { supplierId: r.supplierId },
        },
        data: { preferred: false },
      });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.price_list_imported",
      entityType: "supplier",
      changes: {
        created,
        updated,
        pricesChanged: rows.filter((r) => r.priceChanged).length,
        suppliers: [...new Set(rows.map((r) => r.supplierId))].length,
      },
    });
    return { ok: true, imported: rows.length, created, updated, errors: [] };
  });
}
