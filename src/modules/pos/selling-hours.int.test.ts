import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import {
  addMenuItemPrice,
  createMenuCategory,
  createMenuItem,
  updateMenuCategory,
} from "@/modules/menu/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import { applyCountryPreset, getTaxSetup, updateTaxSettings } from "@/modules/tax/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { withTenantTx } from "@/server/db/transactions";
import { createTenant, expectAppError } from "../../../test/support/factories";
import { clockIn } from "./board-rules";
import { createOrderingChannel, placeGuestOrder, publicMenu } from "./ordering";
import { createRegister, openShift, submitOrder, tillData } from "./service";
import { addTabLines, createFloor, openTab } from "./tables";

/** Menu categories sold only during their hours (ADR-204). Prices include 15 % VAT. */

const TZ = "Asia/Riyadh";
const MINUTE = 60_000;

let ctx: TenantContext;
let branchId: string;
let register: string;
let shiftId: string;
let breakfast: string;
let eggs: string;
let cola: string;
let web: { publicToken: string };

/** HH:MM at the branch, `minutes` from now. */
const at = (minutes: number) => clockIn(TZ, new Date(Date.now() + minutes * MINUTE));
const card = (amount: string) => [{ method: "CARD" as const, amount }];
const order = (itemId: string, extra = {}) => ({
  orderId: randomUUID(),
  registerId: register,
  channel: "TAKEAWAY" as const,
  lines: [{ itemId, quantity: "1" }],
  payments: card("23"),
  expectedTotal: "23",
  ...extra,
});
/** Breakfast hours, in minutes from now; selling limited to them unless `sell` is false. */
const breakfastHours = (from: number, to: number, sell = true) =>
  updateMenuCategory(ctx, breakfast, {
    name: "Breakfast",
    boardFrom: at(from),
    boardTo: at(to),
    sellInHoursOnly: sell ? "on" : undefined,
  });
async function expectRule(promise: Promise<unknown>, rule: string) {
  const error = await promise.then(
    () => null,
    (e: { code?: string; details?: { rule?: string } }) => e,
  );
  expect(error?.code).toBe("BUSINESS_RULE_VIOLATION");
  expect(error?.details?.rule).toBe(rule);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("selling-hours", { baseCurrency: "SAR", timeZone: TZ }));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  await applyCountryPreset(ctx, "SA");
  const codes = Object.fromEntries((await getTaxSetup(ctx)).codes.map((c) => [c.code, c.id]));
  await updateTaxSettings(ctx, {
    country: "SA",
    vatRegistered: "on",
    pricesIncludeTax: "on",
    vatNumber: "310122393500003",
    defaultSalesTaxCodeId: codes.STD,
    defaultPurchaseTaxCodeId: codes.STD,
  });
  branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, { branchId, code: "KIT", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const item = async (code: string, categoryId: string) => {
    const productId = (
      await createProduct(ctx, {
        sku: code,
        nameEn: code,
        type: "FINISHED_GOOD",
        baseUomId: units.each,
      })
    ).id;
    await postOpeningBalance(ctx, {
      warehouseId: kitchen,
      productId,
      quantity: "50",
      uomId: units.each,
      unitCost: "2",
    });
    const id = (
      await createMenuItem(ctx, { code, name: code, categoryId, kind: "ITEM", productId })
    ).id;
    for (const channel of ["TAKEAWAY", "DINE_IN"])
      await addMenuItemPrice(ctx, id, { channel, price: "23", effectiveFrom: businessDate(TZ) });
    return id;
  };
  breakfast = (await createMenuCategory(ctx, { name: "Breakfast" })).id;
  const drinks = (await createMenuCategory(ctx, { name: "Drinks" })).id;
  eggs = await item("EGGS", breakfast);
  cola = await item("COLA", drinks);
  register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "TILL1", name: "Till" })
  ).id;
  shiftId = (await openShift(ctx, register, { openingFloat: "0" })).id;
  await createFloor(ctx, { branchId, warehouseId: kitchen, name: "Main" });
  web = await createOrderingChannel(ctx, {
    kind: "WEB",
    name: "Pick-up online",
    branchId,
    channels: ["TAKEAWAY"],
  });
}, 60_000);

afterAll(async () => {
  await getDb().$disconnect();
});

describe("selling hours (ADR-204)", () => {
  it("needs the category's hours", async () => {
    await expectAppError(
      updateMenuCategory(ctx, breakfast, { name: "Breakfast", sellInHoursOnly: "on" }),
      "VALIDATION_FAILED",
    );
    // The database refuses it too.
    await expect(
      withTenantTx(ctx.organizationId, (tx) =>
        tx.menuCategory.update({ where: { id: breakfast }, data: { sellInHoursOnly: true } }),
      ),
    ).rejects.toThrow();
  });

  it("sells at the till during the hours and refuses outside them", async () => {
    await breakfastHours(-60, 60);
    await submitOrder(ctx, order(eggs));
    await breakfastHours(60, 120);
    await expectRule(submitOrder(ctx, order(eggs)), "MENU_ITEM_OUTSIDE_HOURS");
    // Other categories sell all day.
    await submitOrder(ctx, order(cola));
  });

  it("only limits the menu boards when selling is not limited", async () => {
    await breakfastHours(60, 120, false);
    await submitOrder(ctx, order(eggs));
  });

  it("takes an order queued offline at the time it was taken", async () => {
    // Breakfast ended a minute ago; the till took the order while it was on (an order
    // may be up to 5 minutes older than its shift, ADR-060).
    await breakfastHours(-4, -1);
    await submitOrder(
      ctx,
      order(eggs, { shiftId, orderedAt: new Date(Date.now() - 2.5 * MINUTE).toISOString() }),
    );
    await expectRule(
      submitOrder(ctx, order(eggs, { shiftId, orderedAt: new Date().toISOString() })),
      "MENU_ITEM_OUTSIDE_HOURS",
    );
  });

  it("gives the till each category's selling hours", async () => {
    await breakfastHours(60, 120);
    const items = (await tillData(ctx, register)).channels.find(
      (c) => c.channel === "TAKEAWAY",
    )!.items;
    expect(items.find((i) => i.id === eggs)!.category.sellingHours).toEqual({
      from: at(60),
      to: at(120),
    });
    expect(items.find((i) => i.id === cola)!.category.sellingHours).toBe(null);
  });

  it("checks items when they are added to a check", async () => {
    const tab = await openTab(ctx, { branchId, label: "Window", guests: "1" });
    await breakfastHours(60, 120);
    await expectRule(
      addTabLines(ctx, tab.id, { lines: [{ itemId: eggs, quantity: "1" }] }),
      "MENU_ITEM_OUTSIDE_HOURS",
    );
    await breakfastHours(-60, 60);
    await addTabLines(ctx, tab.id, { lines: [{ itemId: eggs, quantity: "1" }] });
  });

  it("checks guest orders on the ordering page", async () => {
    const guest = () => ({
      key: randomUUID(),
      channel: "TAKEAWAY",
      name: "Sara",
      phone: "0501234567",
      lines: [{ itemId: eggs, quantity: 1 }],
    });
    await breakfastHours(60, 120);
    await expectRule(
      placeGuestOrder(web.publicToken, guest(), "10.0.0.9"),
      "MENU_ITEM_OUTSIDE_HOURS",
    );
    const menu = await publicMenu(web.publicToken);
    expect(
      menu!.channels[0].items.find((i) => i.id === eggs)!.category.sellingHours,
    ).not.toBeNull();
    await breakfastHours(-60, 60);
    const placed = await placeGuestOrder(web.publicToken, guest(), "10.0.0.9");
    expect(placed.duplicate).toBe(false);
  });
});
