import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  completeProduction,
  createProductionOrder,
  prepList,
  setRecipeOutputProduct,
} from "./service";

/** The day's prep list on the kitchen screen (ADR-297). */

let ctx: TenantContext;
let branchId: string;
let today: string;
const orders: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("prep-list"));
  today = businessDate(ctx.timeZone);
  const u = Object.fromEntries((await listUnits(ctx)).map((x) => [x.code, x.id]));
  branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  const kitchen = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const tomato = (
    await createProduct(ctx, {
      sku: "TOMATO",
      nameEn: "Tomato",
      type: "RAW_MATERIAL",
      baseUomId: u.kg,
    })
  ).id;
  const sauce = (
    await createProduct(ctx, {
      sku: "SAUCE-K",
      nameEn: "Sauce",
      type: "SEMI_FINISHED",
      baseUomId: u.kg,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId: tomato,
    quantity: "20",
    uomId: u.kg,
    unitCost: "2",
  });
  const r = await createRecipe(ctx, {
    code: "SAUCE",
    name: "Tomato sauce",
    type: "PREPARATION",
    yieldQuantity: "2",
    yieldUomId: u.kg,
  });
  await addIngredient(ctx, r!.versionId, {
    item: `product:${tomato}`,
    quantity: "2.4",
    uomId: u.kg,
  });
  await activateVersion(ctx, r!.versionId);
  await setRecipeOutputProduct(ctx, r!.id, { productId: sauce });
  for (const [key, plannedFor] of [
    ["late", addDays(today, -1)],
    ["today", today],
    ["later", addDays(today, 2)],
  ] as const)
    orders[key] = (
      await createProductionOrder(ctx, {
        recipeId: r!.id,
        warehouseId: kitchen,
        plannedQuantity: "2",
        plannedFor,
      })
    ).id;
});

describe("prep list on the kitchen screen (ADR-297)", () => {
  it("lists planned batches due today or earlier, oldest first", async () => {
    const list = await prepList(ctx, branchId, today);
    expect(list.map((o) => o.id)).toEqual([orders.late, orders.today]);
    expect(list[0]).toMatchObject({
      recipe: { code: "SAUCE" },
      quantity: "2",
      unit: "kg",
      warehouse: "K",
      canComplete: true,
    });
  });

  it("drops a batch once made, and shows others only what they may see", async () => {
    await completeProduction(ctx, orders.today!, { idempotencyKey: `prep-list:${orders.today}` });
    expect((await prepList(ctx, branchId, today)).map((o) => o.id)).toEqual([orders.late]);
    const cashier = (await addMember(ctx, "cashier", { scopeType: "BRANCH", branchId })).ctx;
    expect(await prepList(cashier, branchId, today)).toEqual([]);
  });
});
