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
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** The supplier prices agent asks others to quote after a price rise (ADR-295). */

let ctx: TenantContext;
let warehouseId: string;
let grain: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("supplier-rfq"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  warehouseId = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" }))
    .id;
  const flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  grain = (await createSupplier(ctx, { code: "GRAIN", name: "Grain Co" })).id;
  await saveSupplierProduct(ctx, mill, {
    productId: flour,
    purchaseUomId: units.kg,
    preferred: "on",
  });
  // Grain also supplies flour, but with no recent price: no switch can be proposed.
  await saveSupplierProduct(ctx, grain, { productId: flour, purchaseUomId: units.kg });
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

describe("price rise → quotes (ADR-295)", () => {
  it("proposes asking the other approved suppliers, approved as a draft request for quotation", async () => {
    await runAgentNow(ctx, "SUPPLIER_PRICES");
    const [p] = (await listProposals(ctx)).items.filter((x) => x.kind === "RFQ");
    expect(p.warehouseId).toBe(warehouseId);
    expect(p.detail).toMatchObject({
      supplier: "MILL",
      lines: [{ sku: "FLOUR", quantity: "10", unit: "kg", percent: "20.0" }],
      invite: [{ code: "GRAIN" }],
    });
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const rfq = await getDb().rfq.findFirstOrThrow({
      where: { organizationId: ctx.organizationId },
      include: { lines: true, suppliers: true },
    });
    expect(rfq.status).toBe("DRAFT");
    expect(rfq.lines.map((l) => l.quantity.toString())).toEqual(["10"]);
    expect(rfq.suppliers.map((s) => s.supplierId)).toEqual([grain]);
  });

  it("asks for nothing with the limit at 0", async () => {
    await updateAgent(ctx, "SUPPLIER_PRICES", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { rfqRisePercent: "0" },
    });
    const r = await runAgentNow(ctx, "SUPPLIER_PRICES");
    expect(r.error).toBeUndefined();
    expect(
      (await listProposals(ctx)).items.filter((x) => x.kind === "RFQ" && x.status === "OPEN"),
    ).toEqual([]);
  });
});
