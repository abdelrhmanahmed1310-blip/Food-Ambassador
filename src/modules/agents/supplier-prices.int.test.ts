import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addOrderLine, createOrder, getOrder, submitOrder } from "@/modules/procurement/orders";
import { postReceipt } from "@/modules/procurement/receipts";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The supplier prices agent (ADR-181). */

let ctx: TenantContext;
let flour: string;
let mill: string;
let grain: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("supplier-prices"));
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

describe("supplier prices agent (ADR-181)", () => {
  it("reports a price rise and proposes the cheaper approved supplier", async () => {
    const r = await runAgentNow(ctx, "SUPPLIER_PRICES");
    expect(r.error).toBeUndefined();
    const run = await getRun(ctx, r.runId);
    expect(run.summary).toMatchObject({ priceRises: 1, cheaperSuppliers: 1 });
    expect(run.findings.find((f) => f.code === "SUPPLIER_PRICE_RISE")?.params).toMatchObject({
      supplier: "MILL",
      sku: "FLOUR",
      percent: "20.0",
      latest: "12",
      average: "10",
    });
    const [p] = (await listProposals(ctx)).items.filter((x) => x.kind === "SUPPLIER_SWITCH");
    expect(p.detail).toMatchObject({
      sku: "FLOUR",
      from: "MILL",
      to: "GRAIN",
      fromPrice: "12",
      toPrice: "10",
      saving: "16.7",
    });
  });

  it("makes it preferred on approval by a buyer, and the old one not", async () => {
    const [p] = (await listProposals(ctx)).items.filter((x) => x.kind === "SUPPLIER_SWITCH");
    const cook = (await addMember(ctx, "kitchen", {}, "supplier-prices-cook")).ctx;
    await expectAppError(decideProposal(cook, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const rows = await getDb().supplierProduct.findMany({
      where: { organizationId: ctx.organizationId, productId: flour },
      select: { supplierId: true, preferred: true },
    });
    expect(Object.fromEntries(rows.map((x) => [x.supplierId, x.preferred]))).toEqual({
      [mill]: false,
      [grain]: true,
    });
    const audit = await getDb().auditEvent.count({
      where: {
        organizationId: ctx.organizationId,
        action: "supplier.preferred_set",
        entityId: grain,
      },
    });
    expect(audit).toBe(1);
    // Now Grain is preferred and cheapest: nothing to propose.
    const again = await getRun(ctx, (await runAgentNow(ctx, "SUPPLIER_PRICES")).runId);
    expect(again.summary).toMatchObject({ cheaperSuppliers: 0 });
  });
});
