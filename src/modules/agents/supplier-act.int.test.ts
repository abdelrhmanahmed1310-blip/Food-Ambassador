import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The supplier prices agent acting within limits (ADR-186). */

let ctx: TenantContext;
let flour: string;
let mill: string;
let grain: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("supplier-act"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
  ).id;
  flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  mill = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  grain = (await createSupplier(ctx, { code: "GRAIN", name: "Grain Co" })).id;
  // Mill is preferred at 12 a kg (its last receipt); Grain sells at 10 a kg.
  await saveSupplierProduct(ctx, mill, {
    productId: flour,
    purchaseUomId: units.kg,
    lastUnitPrice: "12",
    preferred: "on",
  });
  // Received three times from Mill: 10, 10, then 12 a kg.
  const { id: orderId } = await createOrder(ctx, { supplierId: mill, warehouseId });
  await addOrderLine(ctx, orderId, {
    productId: flour,
    quantity: "30",
    unitPrice: "10",
    uomId: units.kg,
  });
  await submitOrder(ctx, orderId);
  const line = (await getOrder(ctx, orderId)).lines[0].id;
  for (const price of ["10", "10", "12"])
    await postReceipt(ctx, orderId, {
      lines: [{ purchaseOrderLineId: line, receivedQuantity: "10", unitPrice: price }],
    });
  await saveSupplierProduct(ctx, grain, {
    productId: flour,
    purchaseUomId: units.kg,
    lastUnitPrice: "10",
  });
  await updateAgent(ctx, "SUPPLIER_PRICES", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("supplier prices acting within limits (ADR-186)", () => {
  it("switches the preferred supplier itself when the saving reaches the acting percent", async () => {
    await updateAgent(ctx, "SUPPLIER_PRICES", {
      enabled: true,
      autonomy: "ACT",
      runHour: "6",
      settings: { actSavingPercent: "15", maxActionsPerRun: "1", holdHours: "0" },
    });
    const run = await getRun(ctx, (await runAgentNow(ctx, "SUPPLIER_PRICES")).runId);
    expect(run.summary).toMatchObject({ cheaperSuppliers: 1 });
    const p = (await listProposals(ctx, { status: "APPROVED" })).items.find(
      (x) => x.kind === "SUPPLIER_SWITCH",
    )!;
    expect(p.actedByAgent).toBe(true);
    const rows = await getDb().supplierProduct.findMany({
      where: { organizationId: ctx.organizationId, productId: flour },
      select: { supplierId: true, preferred: true },
    });
    expect(Object.fromEntries(rows.map((x) => [x.supplierId, x.preferred]))).toEqual({
      [mill]: false,
      [grain]: true,
    });
  });
});
