import "server-only";
import { toCsv } from "@/lib/csv";
import { Decimal } from "@/lib/decimal";
import { isCalendarDate } from "@/lib/dates";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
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
import { SALES_CHANNELS, type SalesChannel } from "./rules";
import { checkMenuItemLinks, menuItemSchema } from "./service";

/**
 * Menu items and prices by upload (DECISIONS.md ADR-277): one row per item,
 * or per item and branch when prices differ by branch. A new item code adds
 * the item (a dish by its recipe code or a product by its SKU) in its
 * category — a category not there yet is added; an existing code only adds
 * prices, so an import never changes an item. Prices per channel are dated
 * and append-only, as on the item page. All rows are checked first and
 * nothing is saved unless all are valid. Needs menu.manage.
 */

export const MAX_MENU_ROWS = 2000;

export const MENU_TEMPLATE = toCsv(
  [
    "item_code",
    "name",
    "name_ar",
    "category",
    "recipe_code",
    "sku",
    "product_quantity",
    "barcode",
    "tax_code",
    "branch_code",
    "price_dine_in",
    "price_takeaway",
    "price_delivery",
    "effective_from",
  ],
  [
    [
      "PASTA1",
      "Pasta pomodoro",
      "باستا بومودورو",
      "Mains",
      "PASTA1",
      "",
      "",
      "",
      "",
      "",
      "45",
      "45",
      "49",
      "",
    ],
    ["PASTA1", "", "", "", "", "", "", "", "", "JED", "48", "48", "52", ""],
    [
      "WATER",
      "Water 330 ml",
      "مياه 330 مل",
      "Drinks",
      "",
      "WATER-330",
      "1",
      "6281234567895",
      "",
      "",
      "3",
      "3",
      "4",
      "",
    ],
  ],
);

const PRICE_COLUMNS: Record<SalesChannel, string> = {
  DINE_IN: "price_dine_in",
  TAKEAWAY: "price_takeaway",
  DELIVERY: "price_delivery",
};
const ITEM_COLUMNS = [
  "name",
  "name_ar",
  "category",
  "recipe_code",
  "sku",
  "product_quantity",
  "barcode",
  "tax_code",
] as const;
const COLUMNS: Record<string, string> = {
  code: "item_code",
  name: "name",
  nameAr: "name_ar",
  categoryId: "category",
  recipeId: "recipe_code",
  productId: "sku",
  productQuantity: "product_quantity",
  barcode: "barcode",
  taxCodeId: "tax_code",
};
const columnFor = (path: string) => COLUMNS[path] ?? path;
const key = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

export interface MenuImportResult extends ImportResult {
  items: number;
  prices: number;
  categories: number;
}

export async function importMenu(ctx: TenantContext, text: string): Promise<MenuImportResult> {
  assertPermission(ctx.grants, "menu.manage");
  const failed = (r: ImportResult): MenuImportResult => ({
    ...r,
    items: 0,
    prices: 0,
    categories: 0,
  });
  const parsed = parseImport(text);
  if (!parsed)
    return failed({
      ok: false,
      imported: 0,
      errors: [{ row: 0, column: "", message: "csvMalformed" }],
    });
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_MENU_ROWS)
    return failed(fileTooLarge(records.length));
  const missing = missingColumns(headers, ["item_code"]);
  if (missing) return failed(missing);

  try {
    return await importInTx(ctx, records);
  } catch (error) {
    if (error instanceof MenuRejected)
      return failed({ ok: false, imported: 0, errors: error.errors });
    throw error;
  }
}

class MenuRejected extends Error {
  constructor(readonly errors: RowError[]) {
    super("menu import rejected");
  }
}

async function importInTx(
  ctx: TenantContext,
  records: Array<Record<string, string>>,
): Promise<MenuImportResult> {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const today = businessDate(ctx.timeZone);
    const [items, categories, recipes, products, taxCodes, branches, taxSettings] =
      await Promise.all([
        tx.menuItem.findMany({
          where: { organizationId: org },
          select: { id: true, code: true },
        }),
        tx.menuCategory.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, name: true, nameAr: true },
        }),
        tx.recipe.findMany({ where: { organizationId: org }, select: { id: true, code: true } }),
        tx.product.findMany({ where: { organizationId: org }, select: { id: true, sku: true } }),
        tx.taxCode.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true },
        }),
        tx.branch.findMany({ where: { organizationId: org }, select: { id: true, code: true } }),
        tx.taxSettings.findUnique({ where: { organizationId: org } }),
      ]);
    const itemByCode = new Map(items.map((i) => [i.code.toUpperCase(), i.id]));
    const categoryByName = new Map<string, string>();
    for (const c of categories) {
      categoryByName.set(key(c.name), c.id);
      if (c.nameAr) categoryByName.set(key(c.nameAr), c.id);
    }
    const recipeByCode = new Map(recipes.map((r) => [r.code.toUpperCase(), r.id]));
    const productBySku = new Map(products.map((p) => [p.sku.toUpperCase(), p.id]));
    const taxByCode = new Map(taxCodes.map((t) => [t.code.toUpperCase(), t.id]));
    const branchByCode = new Map(branches.map((b) => [b.code.toUpperCase(), b.id]));

    const errors: RowError[] = [];
    const cell = (r: Record<string, string>, name: string) => (r[name] ?? "").trim();
    const newCategories = new Map<string, string>(); // key → id
    const newItems = new Map<
      string,
      { row: number; data: Awaited<ReturnType<typeof checkMenuItemLinks>> }
    >();
    const firstRow = new Map<string, number>();
    type Price = {
      row: number;
      code: string;
      channel: SalesChannel;
      branchId: string | null;
      price: string;
      effectiveFrom: string;
    };
    const prices: Price[] = [];
    const priceKeys = new Set<string>();

    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const code = cell(r, "item_code").toUpperCase();
      if (!code) {
        errors.push({ row, column: "item_code", message: "required" });
        continue;
      }
      const existingId = itemByCode.get(code);
      const seenAt = firstRow.get(code);
      if (seenAt === undefined) firstRow.set(code, row);

      // The item itself: on its first row, when it is new.
      if (existingId || seenAt !== undefined) {
        // Later rows, and rows of an existing item, carry prices only.
        const filled = ITEM_COLUMNS.filter((c) => cell(r, c));
        if (existingId && filled.length > 0) {
          errors.push({ row, column: filled[0], message: "menuItemExists" });
          continue;
        }
        if (seenAt !== undefined) {
          const first = records[seenAt - 1];
          const differs = filled.find((c) => cell(r, c) !== cell(first, c));
          if (differs) {
            errors.push({ row, column: differs, message: "itemFieldsDiffer" });
            continue;
          }
        }
      } else {
        const categoryCell = cell(r, "category");
        let categoryId = categoryByName.get(key(categoryCell));
        if (!categoryId && categoryCell) {
          // A new category, made now: the whole file is rolled back on any error.
          categoryId = (
            await tx.menuCategory.create({
              data: {
                organizationId: org,
                name: categoryCell.slice(0, 80),
                sortOrder: categories.length + newCategories.size,
              },
              select: { id: true },
            })
          ).id;
          newCategories.set(key(categoryCell), categoryId);
          categoryByName.set(key(categoryCell), categoryId);
        }
        const recipeCell = cell(r, "recipe_code").toUpperCase();
        const skuCell = cell(r, "sku").toUpperCase();
        const taxCell = cell(r, "tax_code").toUpperCase();
        const recipeId = recipeCell ? recipeByCode.get(recipeCell) : undefined;
        const productId = skuCell ? productBySku.get(skuCell) : undefined;
        const taxCodeId = taxCell ? taxByCode.get(taxCell) : undefined;
        let bad = false;
        if (recipeCell && !recipeId) {
          errors.push({ row, column: "recipe_code", message: "unknownRecipe" });
          bad = true;
        }
        if (skuCell && !productId) {
          errors.push({ row, column: "sku", message: "unknownSku" });
          bad = true;
        }
        if (taxCell && !taxCodeId) {
          errors.push({ row, column: "tax_code", message: "unknownTaxCode" });
          bad = true;
        }
        const input = menuItemSchema.safeParse({
          code,
          name: r.name,
          nameAr: r.name_ar,
          categoryId: categoryId ?? "",
          kind: "ITEM",
          recipeId: recipeId ?? "",
          productId: productId ?? "",
          productQuantity: r.product_quantity,
          taxCodeId: taxCodeId ?? "",
          barcode: r.barcode,
        });
        if (!input.success) {
          for (const issue of input.error.issues) {
            const path = String(issue.path[0]);
            // An unknown recipe or SKU is already reported.
            if (path === "recipeId" && (recipeCell || skuCell)) continue;
            errors.push({
              row,
              column: path === "categoryId" ? "category" : columnFor(path),
              message: path === "categoryId" ? "required" : issue.message,
            });
          }
          bad = true;
        }
        if (bad || !input.success) continue;
        try {
          // The same checks as an item added by hand.
          newItems.set(code, { row, data: await checkMenuItemLinks(tx, ctx, input.data) });
        } catch (error) {
          errors.push(...rowErrors(row, error, columnFor));
          continue;
        }
      }

      // The prices on this row.
      const branchCell = cell(r, "branch_code").toUpperCase();
      const branchId = branchCell ? branchByCode.get(branchCell) : null;
      if (branchCell && !branchId) {
        errors.push({ row, column: "branch_code", message: "unknownBranch" });
        continue;
      }
      const from = cell(r, "effective_from") || today;
      if (!isCalendarDate(from)) {
        errors.push({ row, column: "effective_from", message: "invalidDate" });
        continue;
      }
      let any = false;
      for (const channel of SALES_CHANNELS) {
        const value = cell(r, PRICE_COLUMNS[channel]);
        if (!value) continue;
        if (!/^\d+(\.\d{1,4})?$/.test(value)) {
          errors.push({ row, column: PRICE_COLUMNS[channel], message: "invalidDecimal" });
          continue;
        }
        any = true;
        const k = `${code}:${channel}:${branchId ?? ""}:${from}`;
        if (priceKeys.has(k)) {
          errors.push({ row, column: PRICE_COLUMNS[channel], message: "priceRowDuplicateInFile" });
          continue;
        }
        priceKeys.add(k);
        prices.push({
          row,
          code,
          channel,
          branchId: branchId ?? null,
          price: value,
          effectiveFrom: from,
        });
      }
      if (!any && existingId)
        errors.push({ row, column: "price_dine_in", message: "menuPriceRequired" });
    }

    // One barcode, one item (ADR-133).
    const barcodes = new Set(
      (
        await tx.menuItem.findMany({
          where: { organizationId: org, barcode: { not: null } },
          select: { barcode: true },
        })
      ).map((i) => i.barcode!),
    );
    for (const item of newItems.values()) {
      if (!item.data.barcode) continue;
      if (barcodes.has(item.data.barcode))
        errors.push({ row: item.row, column: "barcode", message: "menuBarcodeTaken" });
      barcodes.add(item.data.barcode);
    }

    // A price already starting that day for the same item, channel and branch.
    const existingPrices = await tx.menuItemPrice.findMany({
      where: {
        organizationId: org,
        itemId: {
          in: [...new Set(prices.map((p) => itemByCode.get(p.code)).filter(Boolean))] as string[],
        },
      },
      select: { itemId: true, channel: true, branchId: true, effectiveFrom: true },
    });
    const taken = new Set(
      existingPrices.map(
        (p) =>
          `${p.itemId}:${p.channel}:${p.branchId ?? ""}:${p.effectiveFrom.toISOString().slice(0, 10)}`,
      ),
    );
    for (const p of prices) {
      const id = itemByCode.get(p.code);
      if (id && taken.has(`${id}:${p.channel}:${p.branchId ?? ""}:${p.effectiveFrom}`))
        errors.push({
          row: p.row,
          column: PRICE_COLUMNS[p.channel],
          message: "menuPriceDateTaken",
        });
    }

    errors.sort((a, b) => a.row - b.row);
    // Rolls back the categories made on the way.
    if (errors.length > 0) throw new MenuRejected(errors);

    // ─── Write: items, prices ───
    const ids = new Map(itemByCode);
    for (const [code, item] of newItems) {
      const created = await tx.menuItem.create({
        data: { organizationId: org, ...item.data },
        select: { id: true },
      });
      ids.set(code, created.id);
    }
    const includesTax = taxSettings?.pricesIncludeTax ?? false;
    if (prices.length > 0)
      await tx.menuItemPrice.createMany({
        data: prices.map((p) => ({
          organizationId: org,
          itemId: ids.get(p.code)!,
          channel: p.channel,
          branchId: p.branchId,
          price: new Decimal(p.price).toFixed(),
          includesTax,
          effectiveFrom: new Date(`${p.effectiveFrom}T00:00:00Z`),
          createdByUserId: ctx.userId,
        })),
      });
    await recordAudit(tx, actorOf(ctx), {
      action: "menu_item.imported",
      entityType: "menu_item",
      changes: { items: newItems.size, prices: prices.length, categories: newCategories.size },
    });
    return {
      ok: true,
      imported: records.length,
      items: newItems.size,
      prices: prices.length,
      categories: newCategories.size,
      errors: [],
    };
  });
}
