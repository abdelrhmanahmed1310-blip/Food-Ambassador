import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { ALLERGEN_CODES } from "@/modules/nutrition/allergens";
import {
  declareAllergens,
  generateLabel,
  listLabels,
  recordNutritionProfile,
  reviewLabel,
  verifyAllergenDeclarations,
  verifyNutritionProfile,
} from "@/modules/nutrition/service";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The allergen labels agent (ADR-206). */

let ctx: TenantContext;
let qa: TenantContext;
let flour: string;
let dishId: string;

const allFree = (except: string[] = []) =>
  Object.fromEntries(
    ALLERGEN_CODES.filter((c) => !except.includes(c)).map((c) => [c, "FREE_FROM"]),
  );

beforeAll(async () => {
  ({ ctx } = await createTenant("allergen-labels"));
  qa = (await addMember(ctx, "food_safety", {}, "labels-qa")).ctx;
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  flour = (
    await createProduct(ctx, {
      sku: "FLOUR",
      nameEn: "Flour",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await recordNutritionProfile(ctx, flour, {
    basis: "PER_100G",
    source: "SUPPLIER_SPEC",
    reference: "Mill spec 1",
    energyKcal: "300",
    fat: "1",
    saturatedFat: "0.5",
    carbohydrate: "70",
    sugars: "1",
    protein: "10",
    salt: "0.1",
  });
  await declareAllergens(ctx, flour, {
    source: "SUPPLIER_SPEC",
    reference: "Mill spec 1",
    statements: { ...allFree(["GLUTEN"]), GLUTEN: "CONTAINS" },
  });
  await verifyNutritionProfile(qa, flour);
  await verifyAllergenDeclarations(qa, flour);
  const dish = await createRecipe(ctx, {
    code: "FLATBREAD",
    name: "Flatbread",
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: units.kg,
    portions: "4",
  });
  await addIngredient(ctx, dish!.versionId, {
    item: `product:${flour}`,
    quantity: "1",
    uomId: units.kg,
  });
  await activateVersion(ctx, dish!.versionId);
  dishId = dish!.id;
  const label = await generateLabel(ctx, dishId);
  await reviewLabel(qa, label.id, { decision: "APPROVE" });
  await updateAgent(ctx, "ALLERGEN_LABELS", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { reportUnknown: false },
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const run = async () => getRun(ctx, (await runAgentNow(ctx, "ALLERGEN_LABELS")).runId);

describe("allergen labels agent (ADR-206)", () => {
  it("is quiet while the approved label matches its data", async () => {
    const r = await run();
    expect(r.status).toBe("SUCCEEDED");
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatchObject({ outOfDate: 0, relabels: 0 });
  });

  it("flags a label missing an allergen as critical and proposes a new label for review", async () => {
    // The mill's new specification adds a sesame cross-contact warning.
    await declareAllergens(ctx, flour, {
      source: "SUPPLIER_SPEC",
      reference: "Mill spec 2",
      statements: { ...allFree(["GLUTEN", "SESAME"]), GLUTEN: "CONTAINS", SESAME: "MAY_CONTAIN" },
    });
    await verifyAllergenDeclarations(qa, flour);
    const r = await run();
    expect(r.findings.map((f) => [f.severity, f.code, f.params.added])).toEqual([
      ["CRITICAL", "LABEL_OUT_OF_DATE", "SESAME"],
    ]);
    const [p] = (await listProposals(ctx)).items.filter((x) => x.kind === "RELABEL");
    expect(p.detail).toMatchObject({ recipe: "FLATBREAD", labelNo: 1, added: ["SESAME"] });
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    // A new label waits for a second person; the approved one stays until then.
    const labels = await listLabels(ctx, dishId);
    expect(labels.map((l) => [l.labelNo, l.status])).toEqual([
      [2, "PENDING_REVIEW"],
      [1, "APPROVED"],
    ]);
    // While it waits, the agent reports but does not propose again.
    const again = await run();
    expect(again.summary).toMatchObject({ outOfDate: 1, relabels: 0 });
    // Someone who cannot make labels does not see the proposal.
    const cashier = (await addMember(ctx, "cashier", {}, "labels-cashier")).ctx;
    expect((await listProposals(cashier)).items).toEqual([]);
  });

  it("makes the new label itself once trusted, still waiting for review (ADR-209)", async () => {
    // Label 2 is reviewed and approved first, so a new one may be made.
    const [pending] = (await listLabels(ctx, dishId)).filter((l) => l.status === "PENDING_REVIEW");
    await reviewLabel(qa, pending.id, { decision: "APPROVE" });
    // A second recipe change: the flour now contains milk too.
    await declareAllergens(ctx, flour, {
      source: "SUPPLIER_SPEC",
      reference: "Mill spec 3",
      statements: {
        ...allFree(["GLUTEN", "SESAME", "MILK"]),
        GLUTEN: "CONTAINS",
        SESAME: "MAY_CONTAIN",
        MILK: "CONTAINS",
      },
    });
    await verifyAllergenDeclarations(qa, flour);
    await updateAgent(ctx, "ALLERGEN_LABELS", {
      enabled: true,
      autonomy: "ACT",
      runHour: "6",
      settings: { reportUnknown: false, maxActionsPerRun: "1", holdHours: "0" },
    });
    await run();
    const done = (await listProposals(ctx, { status: "APPROVED" })).items.find(
      (p) => p.kind === "RELABEL" && p.actedByAgent,
    );
    expect(done).toBeTruthy();
    expect((await listLabels(ctx, dishId))[0]).toMatchObject({
      labelNo: 3,
      status: "PENDING_REVIEW",
    });
  });
});
