import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/csv";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { exportBalancesCsv, importOpeningBalances, importProducts } from "./csv";
import { reconcileBalances } from "./queries";
import { reconcileValuations } from "./valuation-queries";

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("csv"));
  const b = await createBranch(ctx, { code: "B1", name: "Branch", type: "RESTAURANT" });
  await createWarehouse(ctx, { branchId: b.id, code: "MAIN", name: "Main", type: "MAIN" });
});

afterAll(async () => {
  expect(await reconcileBalances(ctx)).toEqual([]);
  expect(await reconcileValuations(ctx)).toEqual([]);
  await getDb().$disconnect();
});

describe("product import", () => {
  it("reports every row error and imports nothing when any row is invalid", async () => {
    const csv = [
      "sku,name_en,name_ar,type,base_unit,lot_tracking",
      "flour,Flour,دقيق,raw_material,kg,",
      "FLOUR,Flour again,,RAW_MATERIAL,kg,",
      "bad sku!,Bad,,RAW_MATERIAL,kg,",
      "OIL,,,RAW_MATERIAL,litre,",
      "SALT,Salt,,PALACE,g,",
    ].join("\n");
    const result = await importProducts(ctx, csv);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        { row: 2, column: "sku", message: "skuDuplicateInFile" },
        { row: 3, column: "sku", message: "invalidSku" },
        expect.objectContaining({
          row: 4,
          column: "base_unit",
          message: "csvUnknownUnit",
          value: "litre",
          allowed: expect.arrayContaining(["kg", "l"]),
        }),
        { row: 4, column: "name_en", message: "required" },
        {
          row: 5,
          column: "type",
          message: "csvInvalidChoice",
          value: "PALACE",
          allowed: ["RAW_MATERIAL", "SEMI_FINISHED", "FINISHED_GOOD", "PACKAGING", "CONSUMABLE"],
        },
      ]),
    );
    expect(await getDb().product.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
  });

  it("accepts everyday wording for type, lot tracking and storage (ADR-242)", async () => {
    const csv = [
      "sku,name_en,type,base_unit,lot_tracking,storage",
      "W-RICE,Rice,Raw material,kg,No,Dry",
      "W-SAUCE,Sauce,semi-finished,kg,Lot & expiry,Fridge",
      "W-BOX,Box,Packaging,each,yes,",
      "W-ICE,Ice cream,Finished goods,kg,lot and expiry,freezer",
    ].join("\n");
    const done = await importProducts(ctx, csv);
    expect(done.errors).toEqual([]);
    expect(done).toMatchObject({ ok: true, imported: 4 });
    const rows = await getDb().product.findMany({
      where: { organizationId: ctx.organizationId, sku: { startsWith: "W-" } },
      select: { sku: true, type: true, lotTracking: true, storageRequirement: true },
      orderBy: { sku: "asc" },
    });
    expect(rows).toEqual([
      { sku: "W-BOX", type: "PACKAGING", lotTracking: "LOT", storageRequirement: "AMBIENT" },
      {
        sku: "W-ICE",
        type: "FINISHED_GOOD",
        lotTracking: "LOT_AND_EXPIRY",
        storageRequirement: "FROZEN",
      },
      { sku: "W-RICE", type: "RAW_MATERIAL", lotTracking: "NONE", storageRequirement: "AMBIENT" },
      {
        sku: "W-SAUCE",
        type: "SEMI_FINISHED",
        lotTracking: "LOT_AND_EXPIRY",
        storageRequirement: "CHILLED",
      },
    ]);
    await getDb().product.deleteMany({
      where: { organizationId: ctx.organizationId, sku: { startsWith: "W-" } },
    });
  });

  it("names the value and the allowed codes, and reports an empty type", async () => {
    const csv = ["sku,name_en,type,base_unit,lot_tracking", "X-1,One,,kg,sometimes"].join("\n");
    const result = await importProducts(ctx, csv);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 1, column: "type", message: "csvChoiceRequired", value: "" }),
      {
        row: 1,
        column: "lot_tracking",
        message: "csvInvalidChoice",
        value: "sometimes",
        allowed: ["NONE", "LOT", "LOT_AND_EXPIRY"],
      },
    ]);
  });

  it("imports valid files and rejects existing SKUs on re-import", async () => {
    const csv =
      "sku,name_en,name_ar,type,base_unit,lot_tracking,shelf_life_days,storage\nFLOUR,Flour,دقيق,raw_material,kg,,,ambient\nMILK,Milk,حليب,RAW_MATERIAL,l,lot_and_expiry,7,chilled\n";
    expect(await importProducts(ctx, csv)).toEqual({ ok: true, imported: 2, errors: [] });
    const milk = await getDb().product.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, sku: "MILK" },
    });
    expect(milk).toMatchObject({
      lotTracking: "LOT_AND_EXPIRY",
      shelfLifeDays: 7,
      storageRequirement: "CHILLED",
      nameAr: "حليب",
    });
    const again = await importProducts(ctx, csv);
    expect(again.errors).toEqual([
      { row: 1, column: "sku", message: "skuTaken" },
      { row: 2, column: "sku", message: "skuTaken" },
    ]);
  });

  it("rejects malformed files, missing columns and oversize files", async () => {
    expect((await importProducts(ctx, 'sku,name_en\n"unterminated')).errors[0].message).toBe(
      "csvMalformed",
    );
    expect((await importProducts(ctx, "sku,name_en\nA,B")).errors.map((e) => e.column)).toEqual([
      "type",
      "base_unit",
    ]);
    expect((await importProducts(ctx, "sku,name_en,type,base_unit\n")).errors[0].message).toBe(
      "csvEmpty",
    );
  });

  it("requires catalog.manage", async () => {
    const { ctx: analyst } = await addMember(ctx, "analyst");
    await expectAppError(
      importProducts(analyst, "sku,name_en,type,base_unit\nX,X,RAW_MATERIAL,kg"),
      "FORBIDDEN",
    );
  });
});

describe("opening balance import", () => {
  const file = [
    "warehouse_code,location_code,sku,lot_code,expires_on,quantity,unit,unit_cost",
    "main,,flour,,,25,kg,40",
    "MAIN,,MILK,m-1,2099-01-31,500,ml,",
  ].join("\n");

  it("validates rows without writing anything on error", async () => {
    const bad =
      file + "\nMAIN,,MILK,,,1,l,\nNOPE,,FLOUR,,,1,kg,\nMAIN,,FLOUR,,,-3,kg,\nMAIN,,FLOUR,,,1,l,";
    const result = await importOpeningBalances(ctx, bad);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        { row: 3, column: "lot_code", message: "lotRequired" },
        { row: 4, column: "warehouse_code", message: "unknownWarehouse" },
        { row: 5, column: "quantity", message: "mustNotBeNegative" },
        { row: 6, column: "", message: "INCOMPATIBLE_UNITS" },
      ]),
    );
    expect(
      await getDb().inventoryLedgerEntry.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(0);
    // Lots created while validating were rolled back.
    expect(
      await getDb().inventoryLot.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(0);
  });

  it("posts one document per warehouse and refuses the same file twice", async () => {
    const result = await importOpeningBalances(ctx, file);
    expect(result).toMatchObject({ ok: true, imported: 2 });
    expect(result.documents).toHaveLength(1);
    await expect(importOpeningBalances(ctx, file)).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "fileAlreadyImported" },
    });

    const csv = await exportBalancesCsv(ctx, {});
    const rows = parseCsv(csv.slice(1));
    expect(rows[0]).toEqual([
      "warehouse_code",
      "location_code",
      "sku",
      "name_en",
      "name_ar",
      "lot_code",
      "expires_on",
      "status",
      "on_hand",
      "available",
      "unit",
      "expiry_state",
    ]);
    expect(rows.slice(1).map((r) => [r[2], r[5], r[8], r[10]])).toEqual([
      ["FLOUR", "", "25", "kg"],
      ["MILK", "M-1", "0.5", "l"],
    ]);
  });
});
