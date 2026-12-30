import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { createPestDevice, pestOverview, raiseNcFromPestCheck, recordPestCheck } from "./pest";
import {
  addParameter,
  approveSpecification,
  createSpecification,
  getSpecification,
  newSpecificationVersion,
  updateSpecification,
} from "./specifications";
import {
  addLine,
  approveAssessment,
  createAssessment,
  getAssessment,
  listAssessments,
  removeLine,
  reviseAssessment,
} from "./vulnerability";

/** Product specifications (ADR-318), pest control (ADR-319), fraud and defense (ADR-320). */

let ctx: TenantContext;
let second: TenantContext;
let cashier: TenantContext;
let branchId: string;
let productId: string;

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("fsprograms"));
  second = (await addMember(ctx, "food_safety", {}, "fsprograms-fs")).ctx;
  cashier = (await addMember(ctx, "cashier", {}, "fsprograms-cashier")).ctx;
  branchId = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  const each = (await listUnits(ctx)).find((u) => u.code === "each")!.id;
  productId = (
    await createProduct(ctx, {
      sku: "LABNEH",
      nameEn: "Labneh",
      type: "FINISHED_GOOD",
      baseUomId: each,
    })
  ).id;
});

describe("product specifications (ADR-318)", () => {
  it("is written by one person, approved by another, and versioned", async () => {
    const { id } = await createSpecification(ctx, productId, {
      description: "Strained yoghurt",
      storage: "0–4 °C",
      shelfLifeDays: "21",
      shelfLifeBasis: "VALIDATED",
      shelfLifeEvidence: "Shelf-life study SL-03",
    });
    await expectRule(createSpecification(ctx, productId, {}), "SPEC_EXISTS");
    // Nothing tested yet: not approvable.
    await expectRule(approveSpecification(second, id, { note: "OK" }), "SPEC_NO_PARAMETERS");
    await addParameter(ctx, id, {
      category: "MICRO",
      name: "Listeria monocytogenes",
      target: "absent in 25 g",
      method: "ISO 11290-1",
    });
    await addParameter(ctx, id, {
      category: "CHEMICAL",
      name: "pH",
      minValue: "3.9",
      maxValue: "4.6",
    });
    await expectRule(approveSpecification(ctx, id, { note: "OK" }), "SPEC_SELF_APPROVAL");
    await approveSpecification(second, id, { note: "Checked against the study" });
    await expectRule(updateSpecification(ctx, id, { storage: "0–5 °C" }), "SPEC_NOT_DRAFT");
    const v2 = await newSpecificationVersion(ctx, id);
    await expectRule(newSpecificationVersion(ctx, id), "SPEC_DRAFT_EXISTS");
    const draft = await getSpecification(ctx, v2.id);
    // The new draft carries the parameters over.
    expect(draft.spec.version).toBe(2);
    expect(draft.parameters.map((p) => p.name)).toEqual(["Listeria monocytogenes", "pH"]);
    await updateSpecification(ctx, v2.id, { ...base(draft.spec), storage: "0–5 °C" });
    await approveSpecification(second, v2.id, { note: "Storage widened per study SL-04" });
    const v1 = await getDb().productSpecification.findUniqueOrThrow({ where: { id } });
    expect(v1.status).toBe("SUPERSEDED");
    await expect(
      addParameter(cashier, v2.id, { category: "OTHER", name: "x", target: "y" }),
    ).rejects.toThrow();
  });
});

const base = (s: {
  description: string | null;
  shelfLifeDays: number | null;
  shelfLifeBasis: string | null;
  shelfLifeEvidence: string | null;
}) => ({
  description: s.description ?? "",
  shelfLifeDays: s.shelfLifeDays?.toString() ?? "",
  shelfLifeBasis: s.shelfLifeBasis ?? "",
  shelfLifeEvidence: s.shelfLifeEvidence ?? "",
});

describe("pest control (ADR-319)", () => {
  it("tracks devices, checks and sightings, and raises a non-conformance only when asked", async () => {
    const today = businessDate(ctx.timeZone);
    const { id: deviceId } = await createPestDevice(ctx, {
      branchId,
      code: "bs-01",
      kind: "BAIT_STATION",
      location: "Dry store, north wall",
      checkEveryDays: "14",
    });
    await expectRule(
      createPestDevice(ctx, {
        branchId,
        code: "BS-01",
        kind: "BAIT_STATION",
        location: "x",
        checkEveryDays: "14",
      }),
      "DEVICE_CODE_TAKEN",
    );
    // Never checked: due.
    expect((await pestOverview(ctx)).due.map((d) => d.code)).toEqual(["CAI · BS-01"]);
    await recordPestCheck(second, { deviceId, checkedOn: today, activity: "NONE" });
    expect((await pestOverview(ctx)).due).toEqual([]);
    await expectRule(
      recordPestCheck(ctx, { deviceId, checkedOn: addDays(today, 1), activity: "NONE" }),
      "CHECK_IN_FUTURE",
    );
    const sighting = await recordPestCheck(ctx, {
      branchId,
      checkedOn: today,
      activity: "HIGH",
      pest: "RODENT",
      note: "Droppings by the oven",
    });
    const o = await pestOverview(ctx);
    expect(o.activity).toMatchObject({ NONE: 1, HIGH: 1 });
    // Nothing was raised automatically.
    expect(
      await getDb().nonConformance.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(0);
    const nc = await raiseNcFromPestCheck(ctx, sighting.id);
    const row = await getDb().nonConformance.findUniqueOrThrow({ where: { id: nc.id } });
    expect(row).toMatchObject({ severity: "HIGH", branchId });
    expect(row.title).toContain("RODENT");
    await expectRule(raiseNcFromPestCheck(ctx, sighting.id), "NC_ALREADY_RAISED");
    // Checks are a record: the database refuses edits beyond the link.
    await expect(
      recordPestCheck(cashier, { deviceId, checkedOn: today, activity: "NONE" }),
    ).rejects.toThrow();
  });
});

describe("food fraud and food defense (ADR-320)", () => {
  it("scores the organization's threats, approves with a second person and a review date, and revises", async () => {
    const { id } = await createAssessment(ctx, {
      kind: "FRAUD",
      title: "Olive oil",
      scope: "Extra virgin olive oil from two suppliers",
    });
    await expectRule(
      approveAssessment(second, id, {
        note: "OK",
        reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
      }),
      "ASSESSMENT_NO_LINES",
    );
    await expect(
      addLine(ctx, id, { threat: "TAMPERING", description: "x", likelihood: "2", impact: "2" }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await addLine(ctx, id, {
      threat: "DILUTION",
      description: "Blending with cheaper seed oils",
      likelihood: "4",
      impact: "3",
    });
    await expectRule(
      approveAssessment(second, id, {
        note: "OK",
        reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
      }),
      "ASSESSMENT_HIGH_WITHOUT_CONTROLS",
    );
    const a = await getAssessment(ctx, id);
    expect(a.lines[0].risk).toEqual({ score: 12, band: "HIGH" });
    await removeLine(ctx, id, a.lines[0].id);
    await addLine(ctx, id, {
      threat: "DILUTION",
      description: "Blending with cheaper seed oils",
      likelihood: "4",
      impact: "3",
      controls: "Certificate of analysis per lot; yearly authenticity test",
      residualLikelihood: "2",
      residualImpact: "3",
    });
    await expectRule(
      approveAssessment(ctx, id, {
        note: "OK",
        reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
      }),
      "ASSESSMENT_SELF_APPROVAL",
    );
    await expectRule(
      approveAssessment(second, id, { note: "OK", reviewDueOn: businessDate(ctx.timeZone) }),
      "REVIEW_DATE_PAST",
    );
    await approveAssessment(second, id, {
      note: "Agreed",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
    });
    const list = await listAssessments(ctx);
    expect(list[0]).toMatchObject({
      status: "APPROVED",
      top: { score: 12, band: "HIGH" },
      residual: { score: 6, band: "MEDIUM" },
    });
    const r = await reviseAssessment(ctx, id);
    await expectRule(reviseAssessment(ctx, id), "ASSESSMENT_DRAFT_EXISTS");
    expect((await getAssessment(ctx, r.id)).lines).toHaveLength(1);
    await approveAssessment(second, r.id, {
      note: "Reviewed",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 365),
    });
    expect(
      (await getDb().vulnerabilityAssessment.findUniqueOrThrow({ where: { id } })).status,
    ).toBe("SUPERSEDED");
  });
});
