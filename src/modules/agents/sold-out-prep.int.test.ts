import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createRegister } from "@/modules/pos/service";
import { setRecipeOutputProduct } from "@/modules/production/service";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** The sold-out agent proposes a batch of the preparation that ran short (ADR-294). */

let ctx: TenantContext;
let kitchen: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("sold-out-prep"));
  const u = Object.fromEntries((await listUnits(ctx)).map((x) => [x.code, x.id]));
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  kitchen = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const product = async (sku: string, type: string, baseUomId: string) =>
    (await createProduct(ctx, { sku, nameEn: sku, type, baseUomId })).id;
  const tomato = await product("TOMATO", "RAW_MATERIAL", u.kg!);
  const sauce = await product("SAUCE-K", "SEMI_FINISHED", u.kg!);
  const bun = await product("BUN", "RAW_MATERIAL", u.each!);
  // Tomatoes and buns in stock; no sauce made yet.
  for (const [productId, quantity, uomId] of [
    [tomato, "10", u.kg!],
    [bun, "20", u.each!],
  ] as const)
    await postOpeningBalance(ctx, {
      warehouseId: kitchen,
      productId,
      quantity,
      uomId,
      unitCost: "2",
    });
  // Sauce: 2 kg a batch from 2.4 kg of tomatoes.
  const s = await createRecipe(ctx, {
    code: "SAUCE",
    name: "Tomato sauce",
    type: "PREPARATION",
    yieldQuantity: "2",
    yieldUomId: u.kg,
  });
  await addIngredient(ctx, s!.versionId, {
    item: `product:${tomato}`,
    quantity: "2.4",
    uomId: u.kg,
  });
  await activateVersion(ctx, s!.versionId);
  await setRecipeOutputProduct(ctx, s!.id, { productId: sauce });
  // A burger: a bun and 0.1 kg of sauce (from stock).
  const b = await createRecipe(ctx, {
    code: "BURGER",
    name: "Burger",
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: u.each,
    portions: "1",
  });
  await addIngredient(ctx, b!.versionId, { item: `product:${bun}`, quantity: "1", uomId: u.each });
  await addIngredient(ctx, b!.versionId, {
    item: `product:${sauce}`,
    quantity: "0.1",
    uomId: u.kg,
  });
  await activateVersion(ctx, b!.versionId);
  const menu = (await createMenuCategory(ctx, { name: "Menu" })).id;
  await createMenuItem(ctx, {
    code: "BURGER",
    name: "Burger",
    categoryId: menu,
    kind: "ITEM",
    recipeId: b!.id,
  });
  await createRegister(ctx, { branchId, warehouseId: kitchen, code: "T1", name: "Till" });
  await updateAgent(ctx, "SOLD_OUT", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "10",
    settings: { minUnits: "1", backUnits: "10" },
  });
});

describe("sold out → prep batch (ADR-294)", () => {
  it("proposes the burger sold out and a batch of sauce to bring it back", async () => {
    const r = await runAgentNow(ctx, "SOLD_OUT");
    expect(r.error).toBeUndefined();
    const open = (await listProposals(ctx, { status: "OPEN", mine: false })).items;
    expect(open.find((p) => p.kind === "AVAILABILITY")?.detail).toMatchObject({
      item: "Burger",
      units: 0,
      short: ["SAUCE-K"],
    });
    const batch = open.find((p) => p.kind === "PRODUCE")!;
    // 10 burgers need 1 kg of sauce: one 2 kg batch, from 2.4 kg of the 10 kg of tomatoes.
    expect(batch.detail).toMatchObject({
      agentKind: "SOLD_OUT",
      warehouse: "K",
      forItems: ["Burger"],
      lines: [
        {
          recipe: "SAUCE",
          sku: "SAUCE-K",
          batches: "1",
          quantity: "2",
          unit: "kg",
          reason: "SOLD_OUT",
        },
      ],
    });
    await decideProposal(ctx, batch.id, { decision: "APPROVE" });
    const orders = await getDb().productionOrder.findMany({
      where: { organizationId: ctx.organizationId, warehouseId: kitchen },
    });
    expect(orders.map((o) => [o.status, o.plannedQuantity.toString()])).toEqual([["PLANNED", "2"]]);
  });
});
