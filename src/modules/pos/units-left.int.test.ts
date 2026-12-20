import { beforeAll, describe, expect, it } from "vitest";
import { updateAgent } from "@/modules/agents/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { createTenant } from "../../../test/support/factories";
import { createRegister, tillData } from "./service";

/** "Only N left" on the till (ADR-293). */

let ctx: TenantContext;
let register: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("units-left"));
  const each = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id])).each!;
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const kitchen = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const menu = (await createMenuCategory(ctx, { name: "Menu" })).id;
  for (const [code, qty] of [
    ["FRIES", "2"],
    ["COLA", "40"],
  ] as const) {
    const productId = (
      await createProduct(ctx, { sku: code, nameEn: code, type: "FINISHED_GOOD", baseUomId: each })
    ).id;
    ids[code] = (
      await createMenuItem(ctx, { code, name: code, categoryId: menu, kind: "ITEM", productId })
    ).id;
    await addMenuItemPrice(ctx, ids[code]!, {
      channel: "DINE_IN",
      price: "10",
      effectiveFrom: businessDate(ctx.timeZone),
    });
    await postOpeningBalance(ctx, {
      warehouseId: kitchen,
      productId,
      quantity: qty,
      uomId: each,
      unitCost: "2",
    });
  }
  register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "T1", name: "Till" })
  ).id;
});

describe("only N left on the till (ADR-293)", () => {
  it("shows what the stock can still make, below the threshold only", async () => {
    // The sold-out agent's default: below 5, even while it is off.
    expect((await tillData(ctx, register)).unitsLeft).toEqual({ [ids.FRIES!]: 2 });
  });

  it("follows the sold-out agent's setting, 0 turning it off", async () => {
    await updateAgent(ctx, "SOLD_OUT", {
      enabled: false,
      autonomy: "SUGGEST",
      runHour: "10",
      settings: { showLeftBelow: "0" },
    });
    expect((await tillData(ctx, register)).unitsLeft).toEqual({});
  });
});
