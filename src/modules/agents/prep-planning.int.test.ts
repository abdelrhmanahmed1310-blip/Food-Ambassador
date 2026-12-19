import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { saveReorderRule } from "@/modules/procurement/reorder";
import { cancelProductionOrder, setRecipeOutputProduct } from "@/modules/production/service";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** The prep planning agent (ADR-287). */

let ctx: TenantContext;
let ck: string;

const plans = async (status: "OPEN" | "APPROVED" = "OPEN") =>
  (await listProposals(ctx, { status, mine: false })).items.filter((p) => p.kind === "PRODUCE");

beforeAll(async () => {
  ({ ctx } = await createTenant("prep-planning"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const hq = (
    await createBranch(ctx, { code: "CK", name: "Central kitchen", type: "CENTRAL_KITCHEN" })
  ).id;
  ck = (
    await createWarehouse(ctx, { branchId: hq, code: "CK", name: "Central kitchen", type: "MAIN" })
  ).id;
  const tomato = (
    await createProduct(ctx, {
      sku: "TOMATO",
      nameEn: "Tomato",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  const sauce = (
    await createProduct(ctx, {
      sku: "SAUCE-K",
      nameEn: "Tomato sauce (batch)",
      type: "SEMI_FINISHED",
      baseUomId: units.kg,
    })
  ).id;
  const r = await createRecipe(ctx, {
    code: "SAUCE",
    name: "Tomato sauce",
    type: "PREPARATION",
    yieldQuantity: "2",
    yieldUomId: units.kg,
  });
  await addIngredient(ctx, r!.versionId, {
    item: `product:${tomato}`,
    quantity: "2.4",
    uomId: units.kg,
  });
  await activateVersion(ctx, r!.versionId);
  await setRecipeOutputProduct(ctx, r!.id, { productId: sauce });
  // Keep 2 to 5 kg of sauce in the kitchen; there is none.
  await saveReorderRule(ctx, {
    warehouseId: ck,
    productId: sauce,
    uomId: units.kg,
    minQuantity: "2",
    maxQuantity: "5",
  });
  await updateAgent(ctx, "PREP_PLANNING", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "5",
    settings: {},
  });
});

describe("prep planning agent (ADR-287)", () => {
  it("proposes the kitchen's batches, approved as planned production orders", async () => {
    const r = await runAgentNow(ctx, "PREP_PLANNING");
    expect(r.error).toBeUndefined();
    const [p] = await plans();
    expect(p.warehouseId).toBe(ck);
    // Up to 5 kg from none, in 2 kg batches: 3 batches, 6 kg.
    expect(p.detail).toMatchObject({
      warehouse: "CK",
      lines: [{ recipe: "SAUCE", batches: "3", quantity: "6", unit: "kg", reason: "REORDER" }],
    });
    // Unchanged, the open plan stays as it is.
    await runAgentNow(ctx, "PREP_PLANNING");
    expect((await plans()).map((x) => x.id)).toEqual([p.id]);

    // Only someone who may produce in the kitchen decides it.
    const viewer = (await addMember(ctx, "finance", {}, "prep-finance")).ctx;
    await expectAppError(decideProposal(viewer, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const orders = await getDb().productionOrder.findMany({
      where: { organizationId: ctx.organizationId, warehouseId: ck },
    });
    expect(orders.map((o) => [o.status, o.plannedQuantity.toString()])).toEqual([["PLANNED", "6"]]);
    const decided = await listProposals(ctx, { status: "APPROVED", mine: false });
    expect(decided.outcomes[p.id]).toMatchObject({
      state: "IN_PROGRESS",
      step: "PRODUCTION_PLANNED",
      link: `production/${orders[0]!.id}`,
    });
    // The planned batches now count: nothing more to propose today.
    await runAgentNow(ctx, "PREP_PLANNING");
    expect(await plans()).toEqual([]);
  });

  it("makes the planned orders itself once trusted, within its limits", async () => {
    for (const o of await getDb().productionOrder.findMany({
      where: { organizationId: ctx.organizationId, status: "PLANNED" },
    }))
      await cancelProductionOrder(ctx, o.id, { reason: "Not today" });
    await updateAgent(ctx, "PREP_PLANNING", {
      enabled: true,
      autonomy: "ACT",
      runHour: "5",
      settings: { maxActionsPerRun: "1", holdHours: "0" },
    });
    await runAgentNow(ctx, "PREP_PLANNING");
    const done = (await plans("APPROVED")).find((p) => p.actedByAgent);
    expect(done).toBeTruthy();
    expect(
      await getDb().productionOrder.count({
        where: { organizationId: ctx.organizationId, status: "PLANNED" },
      }),
    ).toBe(1);
  });
});
