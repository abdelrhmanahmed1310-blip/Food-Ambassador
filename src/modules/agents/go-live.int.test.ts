import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { runGoLive } from "./go-live";
import { readSettings } from "./rules";

/** The go-live readiness agent (ADR-283). */

let ctx: TenantContext;
const run = (c: TenantContext, settings: Record<string, unknown> = {}) =>
  runGoLive(c, readSettings("GO_LIVE", settings), () => {});
const missing = (r: Awaited<ReturnType<typeof run>>) =>
  r.findings.filter((f) => f.code === "GO_LIVE_STEP_MISSING").map((f) => f.params.step);

beforeAll(async () => {
  ({ ctx } = await createTenant("go-live"));
});

describe("go-live readiness agent (ADR-283)", () => {
  it("lists every step in a new organization and proposes the first three", async () => {
    const r = await run(ctx);
    expect(r.summary).toMatchObject({ done: 0, total: 11 });
    expect(missing(r)).toEqual([
      "BRANCHES",
      "WAREHOUSES",
      "PRODUCTS",
      "SUPPLIERS",
      "SUPPLIER_PRICES",
      "OPENING_STOCK",
      "RECIPES",
      "MENU",
      "STOCK_LEVELS",
      "EMPLOYEES",
      "FOOD_SAFETY",
    ]);
    expect(r.findings[0]).toMatchObject({
      code: "GO_LIVE_PROGRESS",
      params: { done: 0, total: 11 },
    });
    expect(r.findings.find((f) => f.params.step === "PRODUCTS")?.link).toBe(
      "catalog/import#products",
    );
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({
      kind: "FOLLOW_UP",
      entityType: "go_live",
      entityId: ctx.organizationId,
      detail: {
        agentKind: "GO_LIVE",
        steps: [{ step: "BRANCHES" }, { step: "WAREHOUSES" }, { step: "PRODUCTS" }],
        nextStep: { kind: "CHANGE" },
      },
    });
  });

  it("follows the data as it is set up, and the steps chosen in its settings", async () => {
    const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
    const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
      .id;
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" });
    const flour = (
      await createProduct(ctx, {
        sku: "FLOUR",
        nameEn: "Flour",
        type: "RAW_MATERIAL",
        baseUomId: units.kg,
      })
    ).id;
    const sugar = (
      await createProduct(ctx, {
        sku: "SUGAR",
        nameEn: "Sugar",
        type: "RAW_MATERIAL",
        baseUomId: units.kg,
      })
    ).id;
    const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill" })).id;
    await saveSupplierProduct(ctx, mill, {
      productId: flour,
      purchaseUomId: units.kg,
      lastUnitPrice: "4",
    });
    let r = await run(ctx, { checkEmployees: false, checkFoodSafety: false });
    // Half the bought products are priced: below 80 %.
    expect(missing(r)).toEqual([
      "SUPPLIER_PRICES",
      "OPENING_STOCK",
      "RECIPES",
      "MENU",
      "STOCK_LEVELS",
    ]);
    expect(r.findings.find((f) => f.params.step === "SUPPLIER_PRICES")?.params.count).toBe(50);
    await saveSupplierProduct(ctx, mill, {
      productId: sugar,
      purchaseUomId: units.kg,
      lastUnitPrice: "3",
    });
    r = await run(ctx, {
      checkEmployees: false,
      checkFoodSafety: false,
      checkBusinessCustomers: "on",
    });
    expect(missing(r)).toEqual([
      "OPENING_STOCK",
      "RECIPES",
      "MENU",
      "STOCK_LEVELS",
      "BUSINESS_CUSTOMERS",
    ]);
    expect(r.summary).toMatchObject({ done: 5, total: 10 });
  });

  it("is for people who manage the organization's settings", async () => {
    const analyst = (await addMember(ctx, "analyst")).ctx;
    await expect(run(analyst)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
