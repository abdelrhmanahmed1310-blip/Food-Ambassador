import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { updateProcurementSettings } from "@/modules/procurement/settings";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import {
  importEquipment,
  importLocations,
  importStockLevels,
  importSuppliers,
  importWarehouses,
  SETUP_TEMPLATES,
} from "./setup";

/** Set-up lists by upload (ADR-280). */

let ctx: TenantContext;
let riyadh: string;
const org = () => ({ organizationId: ctx.organizationId });

beforeAll(async () => {
  ({ ctx } = await createTenant("setup-import"));
  riyadh = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" });
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  await createProduct(ctx, {
    sku: "FLOUR",
    nameEn: "Flour",
    type: "RAW_MATERIAL",
    baseUomId: units.kg,
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("set-up lists by upload (ADR-280)", () => {
  it("imports every template in order: warehouses, locations, equipment, levels, suppliers", async () => {
    expect(await importWarehouses(ctx, SETUP_TEMPLATES.warehouses)).toMatchObject({
      ok: true,
      imported: 2,
    });
    expect(await importLocations(ctx, SETUP_TEMPLATES.locations)).toMatchObject({
      ok: true,
      imported: 2,
    });
    expect(await importEquipment(ctx, SETUP_TEMPLATES.equipment)).toMatchObject({
      ok: true,
      imported: 1,
    });
    expect(await importStockLevels(ctx, SETUP_TEMPLATES.levels)).toMatchObject({
      ok: true,
      imported: 1,
    });
    expect(await importSuppliers(ctx, SETUP_TEMPLATES.suppliers)).toMatchObject({
      ok: true,
      imported: 1,
    });

    const chiller = await getDb().storageLocation.findFirstOrThrow({
      where: { ...org(), code: "CHILL-1" },
    });
    expect(chiller).toMatchObject({ temperatureZone: "CHILLED", zone: "STORAGE" });
    const fridge = await getDb().equipment.findFirstOrThrow({ where: { ...org(), code: "FR-01" } });
    expect(fridge).toMatchObject({
      branchId: riyadh,
      type: "FRIDGE",
      maintenanceIntervalDays: 90,
      calibrationIntervalDays: null,
    });
    const rule = await getDb().reorderRule.findFirstOrThrow({ where: org() });
    expect([rule.minQuantityBase.toFixed(), rule.maxQuantityBase.toFixed()]).toEqual(["50", "200"]);
    const mill = await getDb().supplier.findFirstOrThrow({ where: { ...org(), code: "MILL" } });
    expect(mill).toMatchObject({
      status: "APPROVED",
      paymentTermsDays: 30,
      taxId: "300000000000003",
    });
  });

  it("replaces a stock level, converting units", async () => {
    const r = await importStockLevels(
      ctx,
      toCsv(
        ["warehouse_code", "sku", "unit", "min_quantity", "max_quantity"],
        [["main", "flour", "g", "10000", "40000"]],
      ),
    );
    expect(r).toMatchObject({ ok: true, imported: 1 });
    const rule = await getDb().reorderRule.findFirstOrThrow({ where: org() });
    expect([rule.minQuantityBase.toFixed(), rule.maxQuantityBase.toFixed()]).toEqual(["10", "40"]);
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const w = await importWarehouses(
      ctx,
      toCsv(
        ["branch_code", "code", "name", "type"],
        [
          ["RYD", "BAR1", "Bar", "BAR"],
          ["RYD", "MAIN", "Again", "MAIN"],
          ["XXX", "W2", "Lost", "MAIN"],
          ["JED", "W3", "Odd", "CELLAR"],
          ["JED", "BAR1", "Twice", "BAR"],
        ],
      ),
    );
    expect(w.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "code", "codeTaken"],
      [3, "branch_code", "unknownBranch"],
      [4, "type", "csvInvalidChoice"],
      [5, "code", "codeDuplicateInFile"],
    ]);
    expect(await getDb().warehouse.count({ where: { ...org(), code: "BAR1" } })).toBe(0);

    const l = await importStockLevels(
      ctx,
      toCsv(
        ["warehouse_code", "sku", "unit", "min_quantity", "max_quantity"],
        [
          ["MAIN", "FLOUR", "l", "1", "2"],
          ["MAIN", "NOPE", "", "1", "2"],
          ["KIT", "FLOUR", "", "5", "1"],
          ["KIT", "FLOUR", "", "x", "0"],
        ],
      ),
    );
    expect(l.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [1, "unit", "INCOMPATIBLE_UNITS"],
      [2, "sku", "unknownSku"],
      [3, "max_quantity", "REORDER_MAX_BELOW_MIN"],
      [4, "min_quantity", "invalidDecimal"],
      [4, "max_quantity", "invalidDecimal"],
    ]);
  });

  it("sends suppliers for approval when the organization asks for it", async () => {
    await updateProcurementSettings(ctx, { supplierApprovalRequired: "on" });
    const r = await importSuppliers(ctx, toCsv(["code", "name"], [["FARM", "Green Farm"]]));
    expect(r.ok).toBe(true);
    expect(
      (await getDb().supplier.findFirstOrThrow({ where: { ...org(), code: "FARM" } })).status,
    ).toBe("PENDING_APPROVAL");
  });

  it("checks each row's branch, and the rights to import at all", async () => {
    const { ctx: riyadhAdmin } = await addMember(ctx, "admin", {
      scopeType: "BRANCH",
      branchId: riyadh,
    });
    const r = await importEquipment(
      riyadhAdmin,
      toCsv(
        ["branch_code", "code", "name", "type"],
        [
          ["RYD", "TH-1", "Probe", "thermometer"],
          ["JED", "TH-2", "Probe", "THERMOMETER"],
        ],
      ),
    );
    expect(r.errors.map((e) => [e.row, e.message])).toEqual([[2, "branchNotYours"]]);
    const cashier = (await addMember(ctx, "cashier")).ctx;
    for (const run of [
      importSuppliers,
      importWarehouses,
      importLocations,
      importEquipment,
      importStockLevels,
    ])
      await expectAppError(run(cashier, "code\nX\n"), "FORBIDDEN");
  });
});
