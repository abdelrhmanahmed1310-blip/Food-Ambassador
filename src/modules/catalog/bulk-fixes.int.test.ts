import { beforeAll, describe, expect, it } from "vitest";
import { declareAllergens } from "@/modules/nutrition/service";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { createCategory, setCategoryArchived } from "./categories";
import { createProduct, listProducts, listUnits, setProductsCategory } from "./service";

/** Products by master data gap, and several put in one category at once (ADR-251). */

let ctx: TenantContext;
const ids: Record<string, string> = {};
let dry: string;
const skus = async (gap: "NO_CATEGORY" | "NO_SUPPLIER_PRICE" | "NO_ALLERGENS") =>
  (await listProducts(ctx, { gap })).items.map((p) => p.sku).sort();

beforeAll(async () => {
  ({ ctx } = await createTenant("bulk-fixes"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  dry = (await createCategory(ctx, { code: "DRY", name: "Dry goods" })).id;
  for (const [sku, type] of [
    ["RICE", "RAW_MATERIAL"],
    ["FLOUR", "RAW_MATERIAL"],
    ["BOX", "PACKAGING"],
    ["BURGER", "FINISHED_GOOD"],
  ])
    ids[sku] = (await createProduct(ctx, { sku, nameEn: sku, type, baseUomId: units.kg })).id;
  const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill" })).id;
  await saveSupplierProduct(ctx, mill, {
    productId: ids.RICE,
    purchaseUomId: units.kg,
    lastUnitPrice: "9",
  });
  await declareAllergens(ctx, ids.RICE!, {
    source: "SUPPLIER_SPEC",
    reference: "Spec 1",
    statements: { GLUTEN: "FREE_FROM" },
  });
});

describe("catalog gaps", () => {
  it("lists products by the agent's gaps", async () => {
    expect(await skus("NO_CATEGORY")).toEqual(["BOX", "BURGER", "FLOUR", "RICE"]);
    // Finished goods are made, not bought.
    expect(await skus("NO_SUPPLIER_PRICE")).toEqual(["BOX", "FLOUR"]);
    expect(await skus("NO_ALLERGENS")).toEqual(["FLOUR"]);
  });

  it("puts several products in one category, for whoever keeps the catalog", async () => {
    expect(
      await setProductsCategory(ctx, { productIds: [ids.RICE, ids.FLOUR], categoryId: dry }),
    ).toEqual({ updated: 2 });
    expect(await skus("NO_CATEGORY")).toEqual(["BOX", "BURGER"]);
    // Already there: nothing to change.
    expect(await setProductsCategory(ctx, { productIds: [ids.RICE], categoryId: dry })).toEqual({
      updated: 0,
    });
    const audits = await getDb().auditEvent.count({
      where: { organizationId: ctx.organizationId, entityId: ids.FLOUR, action: "product.updated" },
    });
    expect(audits).toBe(1);
    const analyst = (await addMember(ctx, "analyst", {}, "bulk-analyst")).ctx;
    await expectAppError(
      setProductsCategory(analyst, { productIds: [ids.BOX], categoryId: dry }),
      "FORBIDDEN",
    );
    await expectAppError(
      setProductsCategory(ctx, { productIds: [], categoryId: dry }),
      "VALIDATION_FAILED",
    );
  });

  it("ignores other organizations' products and refuses an archived category", async () => {
    const other = (await createTenant("bulk-fixes-other")).ctx;
    const theirs = (await createCategory(other, { code: "X", name: "X" })).id;
    await expectAppError(
      setProductsCategory(ctx, { productIds: [ids.BOX], categoryId: theirs }),
      "NOT_FOUND",
    );
    expect(await setProductsCategory(other, { productIds: [ids.BOX], categoryId: theirs })).toEqual(
      { updated: 0 },
    );
    await setCategoryArchived(ctx, dry, true);
    await expectAppError(
      setProductsCategory(ctx, { productIds: [ids.BOX], categoryId: dry }),
      "BUSINESS_RULE_VIOLATION",
    );
  });
});
