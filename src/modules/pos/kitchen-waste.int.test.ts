import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { createStation } from "./kitchen";
import { kitchenWasteOptions, recordKitchenWaste } from "./kitchen-waste";
import { createRegister } from "./service";

/** Waste recorded at the kitchen screen (ADR-298). */

const KEY = randomUUID();

let ctx: TenantContext;
let branchId: string;
let kitchen: string;
let station: string;
let fries: string;
let friesProduct: string;

const stock = async () =>
  (
    await getDb().stockBalance.findMany({
      where: { organizationId: ctx.organizationId, warehouseId: kitchen, productId: friesProduct },
    })
  ).reduce((a, b) => a + Number(b.onHandQuantity), 0);

beforeAll(async () => {
  ({ ctx } = await createTenant("kitchen-waste"));
  const each = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id])).each!;
  branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  kitchen = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  friesProduct = (
    await createProduct(ctx, {
      sku: "FRIES",
      nameEn: "Fries",
      type: "FINISHED_GOOD",
      baseUomId: each,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId: friesProduct,
    quantity: "5",
    uomId: each,
    unitCost: "2",
  });
  const menu = (await createMenuCategory(ctx, { name: "Menu" })).id;
  fries = (
    await createMenuItem(ctx, {
      code: "FRIES",
      name: "Fries",
      categoryId: menu,
      kind: "ITEM",
      productId: friesProduct,
    })
  ).id;
  await addMenuItemPrice(ctx, fries, {
    channel: "DINE_IN",
    price: "10",
    effectiveFrom: businessDate(ctx.timeZone),
  });
  await createRegister(ctx, { branchId, warehouseId: kitchen, code: "T1", name: "Till" });
  station = (
    await createStation(ctx, { branchId, code: "GRILL", name: "Grill", targetMinutes: "10" })
  ).id;
});

describe("waste from the kitchen screen (ADR-298)", () => {
  it("writes off what a thrown-away item uses, with the reason given", async () => {
    const cook = (await addMember(ctx, "kitchen", { scopeType: "BRANCH", branchId })).ctx;
    const options = await kitchenWasteOptions(cook, station);
    expect(options.items.map((i) => i.name)).toEqual(["Fries"]);
    expect(options.products.map((p) => [p.sku, p.unit])).toEqual([["FRIES", "each"]]);
    const r = await recordKitchenWaste(cook, station, {
      item: `menu:${fries}`,
      quantity: "2",
      reason: "DAMAGED",
      idempotencyKey: KEY,
    });
    expect(await stock()).toBe(3);
    const moves = await getDb().inventoryLedgerEntry.findMany({
      where: { organizationId: ctx.organizationId, documentId: r.documentId },
      select: { movementType: true, reasonCode: true },
    });
    expect(moves).toEqual([{ movementType: "WRITE_OFF", reasonCode: "DAMAGED" }]);
    // The same tap twice records it once.
    await recordKitchenWaste(cook, station, {
      item: `menu:${fries}`,
      quantity: "2",
      reason: "DAMAGED",
      idempotencyKey: KEY,
    });
    expect(await stock()).toBe(3);
  });

  it("asks why for other reasons, and is for the branch's kitchen only", async () => {
    await expectAppError(
      recordKitchenWaste(ctx, station, { item: `menu:${fries}`, quantity: "1", reason: "OTHER" }),
      "VALIDATION_FAILED",
    );
    const cashier = (await addMember(ctx, "cashier", { scopeType: "BRANCH", branchId })).ctx;
    await expectAppError(
      recordKitchenWaste(cashier, station, {
        item: `menu:${fries}`,
        quantity: "1",
        reason: "SPOILED",
      }),
      "NOT_FOUND",
    );
  });

  it("writes off an ingredient on its own, in its base unit (ADR-299)", async () => {
    const cook = (await addMember(ctx, "kitchen", { scopeType: "BRANCH", branchId }, "cook-2")).ctx;
    await recordKitchenWaste(cook, station, {
      item: `product:${friesProduct}`,
      quantity: "1",
      reason: "CONTAMINATED",
    });
    expect(await stock()).toBe(2);
    await expectAppError(
      recordKitchenWaste(cook, station, { item: "dish:nope", quantity: "1", reason: "SPOILED" }),
      "VALIDATION_FAILED",
    );
  });
});
