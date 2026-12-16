import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { createProduct, listUnits } from "@/modules/catalog/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { importPriceList, PRICE_LIST_TEMPLATE } from "./price-list-import";
import { createSupplier, saveSupplierProduct } from "./suppliers";

/** Supplier price lists by upload (ADR-274). */

let ctx: TenantContext;
let units: Record<string, string>;
let flour: string;
let mill: string;
let farm: string;

const HEAD = [
  "supplier_code",
  "sku",
  "purchase_unit",
  "price",
  "supplier_sku",
  "lead_time_days",
  "min_order_quantity",
  "preferred",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const links = () =>
  getDb().supplierProduct.findMany({
    where: { organizationId: ctx.organizationId },
    orderBy: { createdAt: "asc" },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("price-list-import"));
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await createProduct(ctx, {
    sku: "EGG",
    nameEn: "Egg",
    type: "RAW_MATERIAL",
    baseUomId: units.each,
  });
  mill = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  farm = (await createSupplier(ctx, { code: "FARM", name: "Farm" })).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("supplier price list upload (ADR-274)", () => {
  it("adds what suppliers sell, with prices, codes and the preferred source", async () => {
    const r = await importPriceList(
      ctx,
      file(
        ["mill", "flour", "kg", "4.25", "FL-55", "2", "50", "yes"],
        ["FARM", "EGG", "each", "0.6", "", "", "", ""],
      ),
    );
    expect(r).toMatchObject({ ok: true, created: 2, updated: 0 });
    const rows = await links();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      supplierId: mill,
      productId: flour,
      supplierSku: "FL-55",
      leadTimeDays: 2,
      preferred: true,
    });
    expect(rows[0].lastUnitPrice?.toFixed()).toBe("4.25");
    expect(rows[0].minOrderQuantity?.toFixed()).toBe("50");
    expect(rows[0].lastPriceAt).not.toBeNull();
  });

  it("updates on a new list, keeps what an empty cell leaves, and moves the preferred source", async () => {
    const before = (await links())[0];
    const r = await importPriceList(
      ctx,
      file(
        ["MILL", "FLOUR", "kg", "4.40", "", "", "", ""],
        ["FARM", "FLOUR", "kg", "4.10", "", "1", "", "yes"],
      ),
    );
    expect(r).toMatchObject({ ok: true, created: 1, updated: 1 });
    const millFlour = (await links()).find((l) => l.supplierId === mill && l.productId === flour)!;
    expect(millFlour.lastUnitPrice?.toFixed()).toBe("4.4");
    expect(millFlour.supplierSku).toBe("FL-55");
    expect(millFlour.leadTimeDays).toBe(2);
    expect(millFlour.preferred).toBe(false);
    expect(millFlour.lastPriceAt!.getTime()).toBeGreaterThanOrEqual(before.lastPriceAt!.getTime());
    const farmFlour = (await links()).find((l) => l.supplierId === farm && l.productId === flour)!;
    expect(farmFlour.preferred).toBe(true);
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const before = await links();
    const r = await importPriceList(
      ctx,
      file(
        ["MILL", "FLOUR", "kg", "9", "", "", "", ""],
        ["NOPE", "FLOUR", "kg", "1", "", "", "", ""],
        ["MILL", "NOSKU", "kg", "1", "", "", "", ""],
        ["MILL", "EGG", "kg", "1", "", "", "", ""],
        ["FARM", "EGG", "each", "", "", "", "", ""],
        ["MILL", "FLOUR", "kg", "1", "", "", "", ""],
        ["FARM", "FLOUR", "kg", "1", "", "", "", "maybe"],
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "supplier_code", "unknownSupplier"],
      [3, "sku", "unknownSku"],
      [4, "purchase_unit", "INCOMPATIBLE_UNITS"],
      [5, "price", "required"],
      [6, "sku", "priceRowDuplicateInFile"],
      [7, "preferred", "csvInvalidChoice"],
    ]);
    expect(await links()).toEqual(before);
  });

  it("allows one preferred supplier per product in a file", async () => {
    const r = await importPriceList(
      ctx,
      file(
        ["MILL", "EGG", "each", "1", "", "", "", "yes"],
        ["FARM", "EGG", "each", "1", "", "", "", "yes"],
      ),
    );
    expect(r.errors.map((e) => e.message)).toEqual(["preferredTwiceInFile"]);
  });

  it("takes its own template, and only from people who manage suppliers", async () => {
    // The template's example codes are not in this organization.
    const r = await importPriceList(ctx, PRICE_LIST_TEMPLATE);
    expect(r.ok).toBe(false);
    const kitchen = (await addMember(ctx, "kitchen")).ctx;
    await expectAppError(importPriceList(kitchen, PRICE_LIST_TEMPLATE), "FORBIDDEN");
  });

  it("matches the supplier page's own save", async () => {
    await saveSupplierProduct(ctx, mill, {
      productId: flour,
      purchaseUomId: units.kg,
      lastUnitPrice: "5",
    });
    const r = await importPriceList(ctx, file(["MILL", "FLOUR", "g", "0.005", "", "", "", ""]));
    expect(r).toMatchObject({ ok: true, updated: 1 });
    const row = (await links()).find((l) => l.supplierId === mill && l.productId === flour)!;
    expect(row.purchaseUomId).toBe(units.g);
  });
});
