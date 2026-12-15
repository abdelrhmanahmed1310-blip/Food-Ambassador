import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance, revalueStock } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import {
  addComboComponent,
  addMenuItemPrice,
  addModifierOption,
  attachModifierGroup,
  createMenuCategory,
  createMenuItem,
  createModifierGroup,
} from "@/modules/menu/service";
import { createRegister, openShift, submitOrder } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { menuEngineering } from "./menu-engineering";

/** Food cost per dish at the time of sale, with options and combos (ADR-270). */

let ctx: TenantContext;
let today: string;
let register: string;
let warehouseId: string;
let each: string;
let bun: string;
let cheese: string;
const ids: Record<string, string> = {};

const sell = (itemId: string, total: string, optionIds: string[] = []) =>
  submitOrder(ctx, {
    orderId: randomUUID(),
    registerId: register,
    channel: "TAKEAWAY",
    lines: [{ itemId, quantity: "1", optionIds }],
    payments: [{ method: "CARD", amount: total }],
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("menu-cost-at-sale", { baseCurrency: "EGP", timeZone: "UTC" }));
  today = businessDate(ctx.timeZone);
  each = (await listUnits(ctx)).find((u) => u.code === "each")!.id;
  const branchId = (await createBranch(ctx, { code: "MC", name: "Branch", type: "RESTAURANT" })).id;
  warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MCK", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const product = async (sku: string, cost: string) => {
    const id = (
      await createProduct(ctx, { sku, nameEn: sku, type: "FINISHED_GOOD", baseUomId: each })
    ).id;
    await postOpeningBalance(ctx, {
      warehouseId,
      productId: id,
      quantity: "100",
      uomId: each,
      unitCost: cost,
    });
    return id;
  };
  bun = await product("BUN", "2");
  cheese = await product("CHEESE", "1");
  const soda = await product("SODA", "3");
  const cat = (await createMenuCategory(ctx, { name: "Mains" })).id;
  const item = async (code: string, productId: string | null, price: string, kind = "ITEM") => {
    const id = (
      await createMenuItem(ctx, {
        code,
        name: code,
        categoryId: cat,
        kind,
        ...(productId ? { productId } : {}),
      })
    ).id;
    await addMenuItemPrice(ctx, id, { channel: "TAKEAWAY", price, effectiveFrom: today });
    ids[code] = id;
    return id;
  };
  const burger = await item("BURGER", bun, "20");
  const drink = await item("DRINK", soda, "10");
  const meal = await item("MEAL", null, "30", "COMBO");
  await addComboComponent(ctx, meal, { componentId: burger });
  await addComboComponent(ctx, meal, { componentId: drink });
  const extras = (
    await createModifierGroup(ctx, { name: "Extras", minSelect: "0", maxSelect: "1" })
  ).id;
  await addModifierOption(ctx, extras, {
    name: "Double cheese",
    priceDelta: "0",
    productId: cheese,
    quantity: "2",
  });
  await attachModifierGroup(ctx, burger, { groupId: extras });
  ids.CHEESE_OPTION = (
    await getDb().modifierOption.findFirstOrThrow({ where: { groupId: extras } })
  ).id;
  register = (await createRegister(ctx, { branchId, warehouseId, code: "MT", name: "Till" })).id;
  await openShift(ctx, register, { openingFloat: "0" });
});

describe("food cost at the time of sale (ADR-270)", () => {
  it("records each line's cost with its option ingredients and combo items", async () => {
    const withCheese = await sell(ids.BURGER!, "20", [ids.CHEESE_OPTION!]);
    const plain = await sell(ids.BURGER!, "20");
    const meal = await sell(ids.MEAL!, "30");
    const cost = async (orderId: string) =>
      (await getDb().posOrderLine.findFirstOrThrow({ where: { orderId } })).costAmount?.toString();
    // Bun 2 + two cheese at 1; bun alone; bun 2 + soda 3.
    expect([await cost(withCheese.id), await cost(plain.id), await cost(meal.id)]).toEqual([
      "4",
      "2",
      "5",
    ]);
  });

  it("uses the cost at the time of sale, not today's, and classifies combos", async () => {
    // Buns now cost 6.
    await revalueStock(ctx, {
      warehouseId,
      productId: bun,
      unitCost: "6",
      reasonCode: "SUPPLIER_PRICE_CHANGE",
    });
    const r = await menuEngineering(ctx, { from: today, to: today });
    const by = (code: string) => r.items.find((i) => i.item.code === code)!;
    // Burgers: 4 and 2 as sold, whatever buns cost now.
    expect([by("BURGER").unitCost?.toFixed(2), by("BURGER").costAtSaleShare?.toFixed(2)]).toEqual([
      "3.00",
      "1.00",
    ]);
    // The combo has a cost and is classified.
    expect(by("MEAL").costGap).toBeNull();
    expect(by("MEAL").menuClass).not.toBeNull();
    expect(by("MEAL").unitCost?.toFixed(2)).toBe("5.00");
  });

  it("falls back to today's cost when no cost was known at the time of sale", async () => {
    // Fries sold before any stock or cost was recorded for them: no line cost.
    const fries = (
      await createProduct(ctx, {
        sku: "FRIES",
        nameEn: "FRIES",
        type: "FINISHED_GOOD",
        baseUomId: each,
      })
    ).id;
    const cat = (await createMenuCategory(ctx, { name: "Sides" })).id;
    const item = (
      await createMenuItem(ctx, {
        code: "FRIES",
        name: "FRIES",
        categoryId: cat,
        kind: "ITEM",
        productId: fries,
      })
    ).id;
    await addMenuItemPrice(ctx, item, { channel: "TAKEAWAY", price: "9", effectiveFrom: today });
    const sold = await sell(item, "9");
    const line = await getDb().posOrderLine.findFirstOrThrow({ where: { orderId: sold.id } });
    expect(line.costAmount).toBeNull();
    // Their cost is known now: 3 each.
    await postOpeningBalance(ctx, {
      warehouseId,
      productId: fries,
      quantity: "10",
      uomId: each,
      unitCost: "3",
    });
    const r = await menuEngineering(ctx, { from: today, to: today });
    const f = r.items.find((i) => i.item.code === "FRIES")!;
    expect([f.unitCost?.toFixed(2), f.costAtSaleShare?.toFixed(2), f.costGap]).toEqual([
      "3.00",
      "0.00",
      null,
    ]);
  });
});
