import { beforeAll, describe, expect, it } from "vitest";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  healthIndex,
  latestHealthScores,
  recordHealthSnapshot,
  saveSelfAssessment,
  selfAssessment,
  saveHealthIndexSettings,
  snapshotAllHealthIndexes,
} from "./service";
import { DEFAULT_WEIGHTS } from "./rules";

/** Food Business Health Index (ADR-315). */

let ctx: TenantContext;
let cashier: TenantContext;
let branchId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("health"));
  branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  cashier = (await addMember(ctx, "cashier", {}, "health-cashier")).ctx;
});

const measureOf = (hi: Awaited<ReturnType<typeof healthIndex>>, key: string) =>
  hi.dimensions.flatMap((d) => d.measures).find((m) => m.key === key)!;

describe("Health Index (ADR-315)", () => {
  it("gives a new organization no score: missing records are not assessed, never a pass", async () => {
    const hi = await healthIndex(ctx);
    expect(hi.overall).toBeNull();
    expect(hi.level).toBeNull();
    expect(hi.confidence).toBe("LOW");
    expect(hi.evidence).toBeLessThan(50);
    expect(measureOf(hi, "FS_COMPLIANCE")).toMatchObject({ score: null, missing: "noRecords" });
    expect(measureOf(hi, "FS_CAPA_ON_TIME").score).toBeNull();
    expect(measureOf(hi, "FIN_FOOD_COST_VS_TARGET")).toMatchObject({
      score: null,
      missing: "noSales",
    });
    // Facts the records do settle are assessed, favourable or not.
    expect(measureOf(hi, "DIG_GO_LIVE").score).not.toBeNull();
    expect(hi.alerts).toEqual([]);
    expect(hi.recommendations.length).toBeGreaterThan(0);
    expect(hi.history).toEqual([]);
  });

  it("reports a critical non-conformance on its own", async () => {
    await raiseNonConformance(ctx, {
      branchId,
      title: "Chiller at 11 °C",
      description: "Compressor failed",
      severity: "CRITICAL",
    });
    const hi = await healthIndex(ctx);
    expect(hi.alerts).toEqual([
      expect.objectContaining({ key: "CRITICAL_NCS", count: 1, dimension: "FOOD_SAFETY" }),
    ]);
    // An open non-conformance is evidence about corrective actions.
    expect(measureOf(hi, "FS_CAPA_ON_TIME").score).not.toBeNull();
  });

  it("takes the organization's weights, dimensions that do not apply and food cost target", async () => {
    await expect(
      saveHealthIndexSettings(ctx, { ...DEFAULT_WEIGHTS, DIGITAL: 20 }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    await saveHealthIndexSettings(ctx, {
      ...DEFAULT_WEIGHTS,
      FOOD_SAFETY: 35,
      notApplicable: ["SUPPLY_CHAIN"],
      foodCostTarget: "31.5",
    });
    const hi = await healthIndex(ctx);
    expect(hi.settings.weights.FOOD_SAFETY).toBe(35);
    expect(hi.settings.foodCostTarget?.toString()).toBe("31.5");
    expect(hi.dimensions.find((d) => d.dimension === "SUPPLY_CHAIN")?.applicable).toBe(false);
    const audit = await getDb().auditEvent.findFirst({
      where: { organizationId: ctx.organizationId, action: "health_index.settings_saved" },
    });
    expect(audit).not.toBeNull();
    await expect(saveHealthIndexSettings(cashier, DEFAULT_WEIGHTS)).rejects.toThrow();
  });

  it("keeps one snapshot a day for the trend", async () => {
    await recordHealthSnapshot(ctx);
    await recordHealthSnapshot(ctx);
    const r = await snapshotAllHealthIndexes();
    expect(r.saved).toBeGreaterThan(0);
    const hi = await healthIndex(ctx);
    expect(hi.history).toHaveLength(1);
    expect(hi.history[0]).toMatchObject({ alerts: 1 });
    // The overview card reads the saved score; no change until there are two days.
    expect(await latestHealthScores(ctx)).toMatchObject({ latest: { alerts: 1 }, change: null });
    expect(await latestHealthScores(cashier)).toBeNull();
  });

  it("is for settings managers, and the same whoever looks", async () => {
    await expect(healthIndex(cashier)).rejects.toThrow();
    await expect(recordHealthSnapshot(cashier)).rejects.toThrow();
    const admin = (await addMember(ctx, "admin", {}, "health-admin")).ctx;
    const [a, b] = await Promise.all([healthIndex(ctx), healthIndex(admin)]);
    expect(b.evidence).toBe(a.evidence);
    expect(b.dimensions.map((d) => d.score)).toEqual(a.dimensions.map((d) => d.score));
  });

  it("adds the self-assessment as its own measure, keeping every answer", async () => {
    expect(measureOf(await healthIndex(ctx), "SELF_FOOD_SAFETY")).toMatchObject({
      score: null,
      missing: "notAnswered",
      provenance: "SELF_ASSESSED",
    });
    const r = await saveSelfAssessment(
      ctx,
      { FS_HACCP_PLAN: "4", FS_RECALL_TESTED: "0", FS_ALLERGEN_CONTROLS: "NA" },
      { FS_HACCP_PLAN: "Plan v3, reviewed in March" },
    );
    expect(r.saved).toBe(3);
    // Saving the same answers again records nothing new.
    expect(
      (
        await saveSelfAssessment(
          ctx,
          { FS_HACCP_PLAN: "4" },
          { FS_HACCP_PLAN: "Plan v3, reviewed in March" },
        )
      ).saved,
    ).toBe(0);
    // A changed answer is added; the earlier one stays.
    await saveSelfAssessment(ctx, { FS_RECALL_TESTED: "2" }, {});
    expect(
      await getDb().healthSelfAnswer.count({
        where: { organizationId: ctx.organizationId, question: "FS_RECALL_TESTED" },
      }),
    ).toBe(2);
    const hi = await healthIndex(ctx);
    expect(measureOf(hi, "SELF_FOOD_SAFETY")).toMatchObject({
      score: 75,
      provenance: "SELF_ASSESSED",
    });
    const form = await selfAssessment(ctx);
    expect(form.find((q) => q.question === "FS_HACCP_PLAN")).toMatchObject({
      level: 4,
      note: "Plan v3, reviewed in March",
      expired: false,
    });
    expect(form.find((q) => q.question === "FS_ALLERGEN_CONTROLS")?.level).toBeNull();
    await expect(saveSelfAssessment(ctx, { FS_HACCP_PLAN: "7" }, {})).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
    });
    await expect(saveSelfAssessment(cashier, { FS_HACCP_PLAN: "1" }, {})).rejects.toThrow();
    // The database keeps answers as they were given.
    const one = await getDb().healthSelfAnswer.findFirstOrThrow({
      where: { organizationId: ctx.organizationId },
    });
    expect(one.questionsVersion).toBe(1);
  });
});
