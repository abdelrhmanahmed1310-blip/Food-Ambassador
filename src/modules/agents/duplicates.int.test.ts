import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addOrderLine, createOrder } from "@/modules/procurement/orders";
import { createSupplier } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { archiveDuplicates, duplicateUse } from "./duplicates";
import { listProposals, runAgentNow, updateAgent } from "./service";

/** Keep one product of a likely-duplicate group and archive the others (ADR-250). */

let ctx: TenantContext;
const ids: Record<string, string> = {};
const proposalFor = async (title: string) =>
  (await listProposals(ctx, { kind: "DATA_FIX", mine: false })).items.find(
    (p) => p.title === title,
  )!;

beforeAll(async () => {
  ({ ctx } = await createTenant("duplicates"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  for (const [sku, name] of [
    ["RICE-A", "Basmati rice"],
    ["RICE-B", "basmati rice"],
    ["OIL-A", "Olive oil"],
    ["OIL-B", "Olive oils"],
  ])
    ids[sku] = (
      await createProduct(ctx, { sku, nameEn: name, type: "RAW_MATERIAL", baseUomId: units.kg })
    ).id;
  // OIL-B is on an open purchase order.
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
  ).id;
  const supplierId = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  const order = await createOrder(ctx, { supplierId, warehouseId });
  await addOrderLine(ctx, order.id, {
    productId: ids["OIL-B"],
    quantity: "5",
    unitPrice: "30",
    uomId: units.kg,
  });
  await updateAgent(ctx, "MASTER_DATA", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  await runAgentNow(ctx, "MASTER_DATA");
});

describe("duplicate merge helper", () => {
  it("says what each product is still used for", async () => {
    const use = await duplicateUse(ctx, [ids["OIL-A"]!, ids["OIL-B"]!]);
    expect(use.map((u) => [u.sku, u.blocks])).toEqual([
      ["OIL-A", []],
      ["OIL-B", ["OPEN_ORDERS"]],
    ]);
  });

  it("archives the free ones and approves the proposal", async () => {
    const p = await proposalFor("RICE-A · RICE-B");
    await expectAppError(
      archiveDuplicates(ctx, p.id, { keepId: ids["OIL-A"] }),
      "BUSINESS_RULE_VIOLATION",
    );
    const analyst = (await addMember(ctx, "analyst", {}, "dup-analyst")).ctx;
    await expectAppError(archiveDuplicates(analyst, p.id, { keepId: ids["RICE-A"] }), "FORBIDDEN");
    expect(await archiveDuplicates(ctx, p.id, { keepId: ids["RICE-A"] })).toEqual({
      kept: "RICE-A",
      archived: ["RICE-B"],
      stillInUse: [],
      decided: true,
    });
    const db = getDb();
    expect(
      (await db.product.findUniqueOrThrow({ where: { id: ids["RICE-B"] } })).archivedAt,
    ).not.toBeNull();
    expect(
      (await db.product.findUniqueOrThrow({ where: { id: ids["RICE-A"] } })).archivedAt,
    ).toBeNull();
    expect((await db.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(
      "APPROVED",
    );
  });

  it("leaves a product in use as it is and keeps the proposal open", async () => {
    const p = await proposalFor("OIL-A · OIL-B");
    expect(await archiveDuplicates(ctx, p.id, { keepId: ids["OIL-A"] })).toEqual({
      kept: "OIL-A",
      archived: [],
      stillInUse: [{ sku: "OIL-B", blocks: ["OPEN_ORDERS"] }],
      decided: false,
    });
    expect((await getDb().agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe(
      "OPEN",
    );
  });
});
