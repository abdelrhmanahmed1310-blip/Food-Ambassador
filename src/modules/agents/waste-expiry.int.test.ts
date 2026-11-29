import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { planConsumptionInTx, postConsumptionInTx } from "@/modules/inventory/consumption";
import { loadWarehouse } from "@/modules/inventory/context";
import { postOpeningBalance, postWriteOff } from "@/modules/inventory/operations";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { withTenantTx } from "@/server/db/transactions";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The waste & expiry agent (ADR-177). */

let ctx: TenantContext;
let units: Record<string, string>;
let whA: string;
let whB: string;
let milk: string;

async function consume(warehouseId: string, productId: string, quantity: string) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    const wh = await loadWarehouse(tx, ctx, warehouseId);
    const plan = await planConsumptionInTx(
      tx,
      ctx,
      wh,
      new Map([[productId, new Decimal(quantity)]]),
    );
    await postConsumptionInTx(tx, ctx, wh, plan.picks, "Test sales");
  });
}

beforeAll(async () => {
  ({ ctx } = await createTenant("waste-expiry"));
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  whA = (await createWarehouse(ctx, { branchId: ruh, code: "A", name: "A", type: "MAIN" })).id;
  whB = (await createWarehouse(ctx, { branchId: jed, code: "B", name: "B", type: "MAIN" })).id;
  milk = (
    await createProduct(ctx, {
      sku: "MILK",
      nameEn: "Milk",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
      lotTracking: "LOT_AND_EXPIRY",
    })
  ).id;
  const today = businessDate(ctx.timeZone);
  // A: 30 kg expiring in 5 days (counting that day); it uses 14 kg in 28 days, 0.5 a day.
  await postOpeningBalance(ctx, {
    warehouseId: whA,
    productId: milk,
    lotCode: "L1",
    expiresOn: addDays(today, 4),
    quantity: "30",
    uomId: units.kg,
    unitCost: "10",
  });
  await consume(whA, milk, "14");
  // B uses 49 kg in 28 days (1.75 a day) and has 1 kg left.
  await postOpeningBalance(ctx, {
    warehouseId: whB,
    productId: milk,
    lotCode: "L3",
    expiresOn: addDays(today, 60),
    quantity: "50",
    uomId: units.kg,
    unitCost: "10",
  });
  await consume(whB, milk, "49");
  // Bread written off this week at A, with no earlier waste.
  const bread = (
    await createProduct(ctx, {
      sku: "BREAD",
      nameEn: "Bread",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: whA,
    productId: bread,
    quantity: "20",
    uomId: units.kg,
    unitCost: "6",
  });
  await postWriteOff(ctx, {
    warehouseId: whA,
    productId: bread,
    stockStatus: "AVAILABLE",
    quantity: "5",
    uomId: units.kg,
    reasonCode: "SPOILED",
  });
  await updateAgent(ctx, "WASTE_EXPIRY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { minWasteValue: "20" },
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("waste & expiry agent (ADR-177)", () => {
  it("finds stock likely to expire unused and waste above normal", async () => {
    const r = await runAgentNow(ctx, "WASTE_EXPIRY");
    expect(r.error).toBeUndefined();
    const run = await getRun(ctx, r.runId);
    expect(run.summary).toMatchObject({ atRisk: 1, transfers: 1, wasteAlerts: 1 });
    // 16 kg left of L1; 0.5 a day for 5 days uses 2.5: 13.5 kg likely unused, at 10.
    expect(run.findings.find((f) => f.code === "AT_RISK_EXPIRY")?.params).toMatchObject({
      warehouse: "A",
      sku: "MILK",
      lot: "L1",
      days: 5,
      quantity: "13.5 kg",
      value: "135.00",
    });
    expect(run.findings.find((f) => f.code === "WASTE_ABOVE_NORMAL")?.params).toMatchObject({
      warehouse: "A",
      sku: "BREAD",
      value: "30.00",
      average: "0.00",
    });
  });

  it("proposes sending what B can use in time, approved as a draft shipment", async () => {
    const [p] = (await listProposals(ctx)).items.filter((x) => x.kind === "TRANSFER");
    // B: 1.75 a day for 4 days after a day in transit = 7, minus the 1 kg it has.
    expect(p.detail).toMatchObject({ from: "A", to: "B", sku: "MILK", lot: "L1", quantity: "6" });
    expect(p.warehouseId).toBe(whA);
    // Someone who may not move stock neither sees nor decides it.
    const viewer = (await addMember(ctx, "finance", {}, "waste-expiry-finance")).ctx;
    expect((await listProposals(viewer)).items.some((x) => x.kind === "TRANSFER")).toBe(false);
    await expectAppError(decideProposal(viewer, p.id, { decision: "APPROVE" }), "FORBIDDEN");

    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const decided = await getDb().agentProposal.findUniqueOrThrow({ where: { id: p.id } });
    const shipmentId = (decided.detail as { shipmentId: string }).shipmentId;
    const shipment = await getDb().stockShipment.findUniqueOrThrow({
      where: { id: shipmentId },
      include: { lines: true },
    });
    expect([shipment.status, shipment.fromWarehouseId, shipment.toWarehouseId]).toEqual([
      "DRAFT",
      whA,
      whB,
    ]);
    expect(shipment.lines.map((l) => l.quantityBase.toString())).toEqual(["6"]);
    // Not proposed again for 30 days after an approval.
    await runAgentNow(ctx, "WASTE_EXPIRY");
    expect(
      (await listProposals(ctx)).items.filter((x) => x.kind === "TRANSFER" && x.status === "OPEN"),
    ).toEqual([]);
  });
});
