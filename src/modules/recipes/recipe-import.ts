import "server-only";
import { toCsv } from "@/lib/csv";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { findProduct, loadUnits, quantityInBaseUnit, toUnitDef } from "@/modules/catalog/service";
import { conversionFactor } from "@/modules/catalog/units";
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
import { activateInTx } from "./recipes";
import { createRecipeSchema, ingredientSchema } from "./schemas";

/**
 * Recipes by upload (DECISIONS.md ADR-275): one row per ingredient line,
 * the recipe's own fields on its first row. Ingredients are products (by
 * SKU) or preparations (by recipe code) — already in the system or in the
 * same file. New recipes only: an existing code is an error, so an import
 * never changes a recipe (changes go through a new version). Each recipe is
 * activated (with its cost snapshot) unless its status says DRAFT; the
 * preparations a recipe uses are activated before it. All rows are checked
 * first and nothing is saved unless all are valid. Needs recipes.manage.
 */

export const MAX_RECIPE_ROWS = 2000;

export const RECIPE_TEMPLATE = toCsv(
  [
    "recipe_code",
    "recipe_name",
    "recipe_name_ar",
    "type",
    "yield_quantity",
    "yield_unit",
    "portions",
    "status",
    "ingredient",
    "ingredient_type",
    "quantity",
    "unit",
    "waste_percent",
    "note",
  ],
  [
    [
      "TOMSAUCE",
      "Tomato sauce",
      "صلصة الطماطم",
      "PREPARATION",
      "5",
      "kg",
      "",
      "",
      "TOMATO",
      "",
      "6",
      "kg",
      "10",
      "Peeled",
    ],
    ["TOMSAUCE", "", "", "", "", "", "", "", "OIL", "", "0.2", "l", "", ""],
    [
      "PASTA1",
      "Pasta pomodoro",
      "باستا بومودورو",
      "DISH",
      "1",
      "each",
      "1",
      "",
      "PASTA",
      "",
      "120",
      "g",
      "",
      "",
    ],
    ["PASTA1", "", "", "", "", "", "", "", "TOMSAUCE", "RECIPE", "150", "g", "", ""],
  ],
);

const RECIPE_FIELDS = [
  "recipe_name",
  "recipe_name_ar",
  "type",
  "yield_quantity",
  "yield_unit",
  "portions",
  "status",
] as const;

const COLUMNS: Record<string, string> = {
  code: "recipe_code",
  name: "recipe_name",
  nameAr: "recipe_name_ar",
  type: "type",
  yieldQuantity: "yield_quantity",
  yieldUomId: "yield_unit",
  portions: "portions",
  item: "ingredient",
  quantity: "quantity",
  uomId: "unit",
  wastePercent: "waste_percent",
  note: "note",
};
const columnFor = (path: string) => COLUMNS[path] ?? path;

const TYPE_WORDS: Record<string, "DISH" | "PREPARATION"> = {
  dish: "DISH",
  menu: "DISH",
  "menu item": "DISH",
  طبق: "DISH",
  preparation: "PREPARATION",
  prep: "PREPARATION",
  "sub-recipe": "PREPARATION",
  "sub recipe": "PREPARATION",
  تحضير: "PREPARATION",
  "وصفة فرعية": "PREPARATION",
};
const typeFrom = (v: string) => TYPE_WORDS[v.trim().toLowerCase()] ?? v.trim().toUpperCase();

/** A placeholder id for a preparation in the same file, until it is created. */
const IN_FILE = "00000000-0000-4000-8000-000000000000";

class ImportAbort extends Error {
  constructor(readonly errors: RowError[]) {
    super("recipe import aborted");
  }
}

export interface RecipeImportResult extends ImportResult {
  recipes: number;
  lines: number;
  activated: number;
}

const failed = (r: ImportResult): RecipeImportResult => ({
  ...r,
  recipes: 0,
  lines: 0,
  activated: 0,
});

type Line = {
  row: number;
  productId: string | null;
  /** An existing recipe's id, or the code of one in the file. */
  subRecipe: { id: string } | { code: string } | null;
  quantity: string;
  uomId: string;
  wasteFraction: string;
  note: string | undefined;
};

type NewRecipe = {
  code: string;
  firstRow: number;
  rows: number[];
  name: string;
  nameAr: string | undefined;
  type: "DISH" | "PREPARATION";
  yieldQuantity: string;
  yieldUomId: string;
  portions: string | undefined;
  activate: boolean;
  lines: Line[];
};

export async function importRecipes(ctx: TenantContext, text: string): Promise<RecipeImportResult> {
  assertPermission(ctx.grants, "recipes.manage");
  const parsed = parseImport(text);
  if (!parsed)
    return failed({
      ok: false,
      imported: 0,
      errors: [{ row: 0, column: "", message: "csvMalformed" }],
    });
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_RECIPE_ROWS)
    return failed(fileTooLarge(records.length));
  const missing = missingColumns(headers, [
    "recipe_code",
    "recipe_name",
    "type",
    "yield_quantity",
    "yield_unit",
    "ingredient",
    "quantity",
    "unit",
  ]);
  if (missing) return failed(missing);

  try {
    return await withTenantTx(ctx.organizationId, async (tx) => {
      const org = ctx.organizationId;
      const units = await loadUnits(tx, ctx);
      const unitByCode = new Map(units.map((u) => [u.code.toLowerCase(), u]));
      const unitById = new Map(units.map((u) => [u.id, u]));
      const unitCodes = [...unitByCode.keys()].sort().slice(0, 25);
      const products = new Map(
        (
          await tx.product.findMany({
            where: { organizationId: org, archivedAt: null },
            select: { id: true, sku: true },
          })
        ).map((p) => [p.sku.toUpperCase(), p.id]),
      );
      const existing = new Map(
        (
          await tx.recipe.findMany({
            where: { organizationId: org },
            select: {
              id: true,
              code: true,
              type: true,
              archivedAt: true,
              versions: { where: { status: "ACTIVE" }, select: { yieldUomId: true } },
            },
          })
        ).map((r) => [r.code.toUpperCase(), r]),
      );
      const errors: RowError[] = [];
      const cell = (r: Record<string, string>, name: string) => (r[name] ?? "").trim();
      const unitError = (row: number, column: string, value: string) =>
        errors.push({ row, column, message: "csvUnknownUnit", value, allowed: unitCodes });

      // ─── The recipes: their own fields from their first row ───
      const recipes = new Map<string, NewRecipe>();
      const order: string[] = [];
      for (const [i, r] of records.entries()) {
        const row = i + 1;
        const code = cell(r, "recipe_code").toUpperCase();
        const known = recipes.get(code);
        if (known) {
          known.rows.push(row);
          // Recipe fields may be repeated on later rows, but must then agree.
          const first = records[known.firstRow - 1];
          for (const f of RECIPE_FIELDS)
            if (cell(r, f) && cell(r, f) !== cell(first, f))
              errors.push({ row, column: f, message: "recipeFieldsDiffer" });
          continue;
        }
        const yieldCell = cell(r, "yield_unit");
        const yieldUnit = unitByCode.get(yieldCell.toLowerCase());
        const parsedRecipe = createRecipeSchema.safeParse({
          code,
          name: r.recipe_name,
          nameAr: r.recipe_name_ar,
          type: typeFrom(cell(r, "type")),
          yieldQuantity: cell(r, "yield_quantity"),
          yieldUomId: yieldUnit?.id ?? "",
          portions: r.portions,
        });
        const statusCell = cell(r, "status").toUpperCase();
        if (statusCell && statusCell !== "ACTIVE" && statusCell !== "DRAFT")
          errors.push({
            row,
            column: "status",
            message: "csvInvalidChoice",
            value: cell(r, "status"),
            allowed: ["ACTIVE", "DRAFT"],
          });
        if (!yieldUnit) unitError(row, "yield_unit", yieldCell);
        else if (yieldUnit.factorToBase === null)
          errors.push({ row, column: "yield_unit", message: "YIELD_UNIT_NOT_FIXED" });
        if (existing.has(code))
          errors.push({ row, column: "recipe_code", message: "recipeCodeTaken" });
        if (!parsedRecipe.success) {
          for (const issue of parsedRecipe.error.issues) {
            const path = String(issue.path[0]);
            if (path === "yieldUomId" && !yieldUnit) continue;
            if (path === "type")
              errors.push({
                row,
                column: "type",
                message: cell(r, "type") ? "csvInvalidChoice" : "csvChoiceRequired",
                value: cell(r, "type"),
                allowed: ["DISH", "PREPARATION"],
              });
            else errors.push({ row, column: columnFor(path), message: issue.message });
          }
          // Keep the code so its later rows are not read as new recipes.
          recipes.set(code, { code, firstRow: row, rows: [row] } as NewRecipe);
          continue;
        }
        const d = parsedRecipe.data;
        recipes.set(code, {
          code: d.code,
          firstRow: row,
          rows: [row],
          name: d.name,
          nameAr: d.nameAr,
          type: d.type,
          yieldQuantity: d.yieldQuantity,
          yieldUomId: d.yieldUomId,
          portions: d.portions,
          activate: statusCell !== "DRAFT",
          lines: [],
        });
        order.push(code);
      }

      // ─── The ingredient lines ───
      const loaded = new Map<string, Awaited<ReturnType<typeof findProduct>>>();
      for (const [i, r] of records.entries()) {
        const row = i + 1;
        const recipe = recipes.get(cell(r, "recipe_code").toUpperCase());
        if (!recipe?.lines) continue;
        const ref = cell(r, "ingredient").toUpperCase();
        const kind = cell(r, "ingredient_type").toUpperCase();
        if (kind && kind !== "PRODUCT" && kind !== "RECIPE") {
          errors.push({
            row,
            column: "ingredient_type",
            message: "csvInvalidChoice",
            value: cell(r, "ingredient_type"),
            allowed: ["PRODUCT", "RECIPE"],
          });
          continue;
        }
        const productId = kind !== "RECIPE" ? products.get(ref) : undefined;
        const inFile = kind !== "PRODUCT" ? recipes.get(ref) : undefined;
        const stored = kind !== "PRODUCT" && !inFile ? existing.get(ref) : undefined;
        const isRecipe = Boolean(inFile || stored);
        if (!ref) {
          errors.push({ row, column: "ingredient", message: "required" });
          continue;
        }
        if (productId && isRecipe) {
          errors.push({ row, column: "ingredient", message: "ingredientAmbiguous" });
          continue;
        }
        if (!productId && !isRecipe) {
          errors.push({ row, column: "ingredient", message: "unknownIngredient", value: ref });
          continue;
        }
        if (inFile === recipe) {
          errors.push({ row, column: "ingredient", message: "RECIPE_CYCLE" });
          continue;
        }
        const subType = inFile ? inFile.type : stored?.type;
        if (isRecipe && (subType !== "PREPARATION" || stored?.archivedAt)) {
          errors.push({ row, column: "ingredient", message: "SUB_RECIPE_NOT_USABLE" });
          continue;
        }
        const unitCell = cell(r, "unit");
        const unit = unitByCode.get(unitCell.toLowerCase());
        const input = ingredientSchema.safeParse({
          item: productId ? `product:${productId}` : `recipe:${stored?.id ?? IN_FILE}`,
          quantity: cell(r, "quantity"),
          uomId: unit?.id ?? "",
          wastePercent: r.waste_percent,
          note: r.note,
        });
        if (!unit) unitError(row, "unit", unitCell);
        if (!input.success) {
          for (const issue of input.error.issues) {
            const path = String(issue.path[0]);
            if (path === "uomId" && !unit) continue;
            errors.push({ row, column: columnFor(path), message: issue.message });
          }
          continue;
        }
        if (!unit) continue;
        try {
          if (productId) {
            let full = loaded.get(productId);
            if (!full) loaded.set(productId, (full = await findProduct(tx, ctx, productId)));
            // The unit must convert to the product's base unit.
            await quantityInBaseUnit(tx, ctx, full, unit.id, input.data.quantity);
          } else {
            // The unit must convert to the preparation's yield unit.
            const yieldUomId = inFile ? inFile.yieldUomId : stored?.versions[0]?.yieldUomId;
            const yieldUnit = yieldUomId ? unitById.get(yieldUomId) : undefined;
            if (yieldUnit) conversionFactor(toUnitDef(unit), toUnitDef(yieldUnit), []);
          }
        } catch (error) {
          errors.push(
            ...rowErrors(row, error, () => "unit").map((e) => ({
              ...e,
              column: e.column || "unit",
            })),
          );
          continue;
        }
        recipe.lines.push({
          row,
          productId: productId ?? null,
          subRecipe: inFile ? { code: inFile.code } : stored ? { id: stored.id } : null,
          quantity: input.data.quantity,
          uomId: unit.id,
          wasteFraction: input.data.wasteFraction,
          note: input.data.note,
        });
      }

      // ─── Order: the preparations a recipe uses come first; no cycles ───
      const rowsWithErrors = new Set(errors.map((e) => e.row));
      const sorted: NewRecipe[] = [];
      const state = new Map<string, "visiting" | "done">();
      const visit = (code: string): boolean => {
        const s = state.get(code);
        if (s === "done") return true;
        if (s === "visiting") return false;
        state.set(code, "visiting");
        const recipe = recipes.get(code)!;
        for (const line of recipe.lines ?? [])
          if (line.subRecipe && "code" in line.subRecipe && !visit(line.subRecipe.code)) {
            errors.push({ row: line.row, column: "ingredient", message: "RECIPE_CYCLE" });
            state.set(code, "done");
            return false;
          }
        state.set(code, "done");
        sorted.push(recipe);
        return true;
      };
      for (const code of order) visit(code);
      for (const recipe of sorted) {
        // A recipe whose lines all have errors already says so on those rows.
        if (recipe.lines.length === 0 && !recipe.rows.some((row) => rowsWithErrors.has(row)))
          errors.push({
            row: recipe.firstRow,
            column: "ingredient",
            message: "RECIPE_HAS_NO_INGREDIENTS",
          });
        // An active recipe cannot rest on a preparation left as a draft in the file.
        if (recipe.activate)
          for (const line of recipe.lines)
            if (
              line.subRecipe &&
              "code" in line.subRecipe &&
              !recipes.get(line.subRecipe.code)!.activate
            )
              errors.push({ row: line.row, column: "ingredient", message: "subRecipeIsDraft" });
      }

      const unique = new Map(errors.map((e) => [`${e.row}:${e.column}:${e.message}`, e]));
      const all = [...unique.values()].sort((a, b) => a.row - b.row);
      if (all.length > 0) return failed({ ok: false, imported: 0, errors: all });

      // ─── Write: recipes, their first version and lines, then activate ───
      const ids = new Map<string, { recipeId: string; versionId: string }>();
      for (const recipe of sorted) {
        const created = await tx.recipe.create({
          data: {
            organizationId: org,
            code: recipe.code,
            name: recipe.name,
            nameAr: recipe.nameAr,
            type: recipe.type,
          },
          select: { id: true },
        });
        const version = await tx.recipeVersion.create({
          data: {
            organizationId: org,
            recipeId: created.id,
            versionNo: 1,
            yieldQuantity: recipe.yieldQuantity,
            yieldUomId: recipe.yieldUomId,
            portions: recipe.portions ?? null,
            createdByUserId: ctx.userId,
          },
          select: { id: true },
        });
        ids.set(recipe.code, { recipeId: created.id, versionId: version.id });
        await tx.recipeIngredient.createMany({
          data: recipe.lines.map((l, n) => ({
            organizationId: org,
            versionId: version.id,
            lineNo: n + 1,
            productId: l.productId,
            subRecipeId: l.subRecipe
              ? "id" in l.subRecipe
                ? l.subRecipe.id
                : ids.get(l.subRecipe.code)!.recipeId
              : null,
            quantity: l.quantity,
            uomId: l.uomId,
            wasteFraction: l.wasteFraction,
            note: l.note,
          })),
        });
      }
      let activated = 0;
      for (const recipe of sorted) {
        if (!recipe.activate) continue;
        try {
          await activateInTx(tx, ctx, ids.get(recipe.code)!.versionId);
          activated += 1;
        } catch (error) {
          throw new ImportAbort(rowErrors(recipe.firstRow, error, columnFor));
        }
      }
      const lines = sorted.reduce((n, r) => n + r.lines.length, 0);
      await recordAudit(tx, actorOf(ctx), {
        action: "recipe.imported",
        entityType: "recipe",
        changes: { recipes: sorted.length, lines, activated },
      });
      return {
        ok: true,
        imported: sorted.length,
        recipes: sorted.length,
        lines,
        activated,
        errors: [],
      };
    });
  } catch (error) {
    if (error instanceof ImportAbort)
      return failed({ ok: false, imported: 0, errors: error.errors });
    throw error;
  }
}
