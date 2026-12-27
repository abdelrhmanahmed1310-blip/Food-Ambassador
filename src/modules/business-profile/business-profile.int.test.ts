import { beforeAll, describe, expect, it } from "vitest";
import { getFeatureSettings } from "@/modules/features/service";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  applyModuleRecommendation,
  getBusinessProfile,
  businessProfilePlan,
  saveBusinessProfile,
} from "./service";

/** The business profile wizard (ADR-315). */

let ctx: TenantContext;

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

const moduleOn = async (key: string) =>
  (await getFeatureSettings(ctx)).find((m) => m.key === key)?.on;

beforeAll(async () => {
  ({ ctx } = await createTenant("business-profile"));
});

describe("onboarding wizard (ADR-315)", () => {
  it("is for settings managers, and needs only the industry and a country", async () => {
    const cashier = (await addMember(ctx, "cashier", {}, "business-profile-cashier")).ctx;
    await expectRule(
      saveBusinessProfile(cashier, { industry: "DISTRIBUTOR", countries: "SA" }, false),
      "FORBIDDEN",
    );
    await expectRule(
      saveBusinessProfile(ctx, { industry: "DISTRIBUTOR", countries: "" }, false),
      "VALIDATION_FAILED",
    );
    expect(await businessProfilePlan(ctx)).toBeNull();
    await saveBusinessProfile(
      ctx,
      { industry: "DISTRIBUTOR", countries: "sa", employeesBand: "1_10" },
      false,
    );
    expect((await getBusinessProfile(ctx))?.completedAt).toBeNull();
  });

  it("recommends modules, agents, figures and a roadmap that follows the data", async () => {
    await saveBusinessProfile(
      ctx,
      { industry: "DISTRIBUTOR", countries: "SA,AE", employeesBand: "1_10", challenges: ["WASTE"] },
      true,
    );
    let plan = (await businessProfilePlan(ctx))!;
    expect(plan.profile.completedAt).not.toBeNull();
    expect(plan.modules.find((m) => m.key === "b2b")).toMatchObject({
      recommended: true,
      on: true,
    });
    expect(plan.modules.find((m) => m.key === "pos")).toMatchObject({
      recommended: false,
      on: true,
    });
    expect(plan.agents.map((a) => a.kind).slice(0, 2)).toEqual(["GO_LIVE", "WASTE_EXPIRY"]);
    expect(plan.figures).toContain("EXPIRING_STOCK");
    const branches = () => plan.roadmap.find((r) => r.kind === "STEP" && r.step === "BRANCHES");
    expect(branches()?.done).toBe(false);
    // No menu step for a distributor; business customers are checked.
    expect(plan.roadmap.some((r) => r.kind === "STEP" && r.step === "MENU")).toBe(false);
    expect(plan.roadmap.some((r) => r.kind === "STEP" && r.step === "BUSINESS_CUSTOMERS")).toBe(
      true,
    );
    await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "WAREHOUSE_SITE" });
    plan = (await businessProfilePlan(ctx))!;
    expect(branches()?.done).toBe(true);
  });

  it("switches recommended modules on, and hides the others only when asked", async () => {
    expect(await applyModuleRecommendation(ctx, false)).toEqual({
      switchedOff: [],
      switchedOn: [],
    });
    expect(await moduleOn("pos")).toBe(true);
    const r = await applyModuleRecommendation(ctx, true);
    expect(r.switchedOff).toEqual(
      expect.arrayContaining(["module:pos", "module:kitchen", "reports.foodCost"]),
    );
    // Never the organization's settings or general functions.
    expect(r.switchedOff).not.toContain("module:settings");
    expect(r.switchedOff).not.toContain("module:general");
    expect(await moduleOn("pos")).toBe(false);
    expect(await moduleOn("b2b")).toBe(true);
    // A later profile needing the point of sale brings it back.
    await saveBusinessProfile(ctx, { industry: "RETAILER", countries: "SA" }, true);
    expect((await applyModuleRecommendation(ctx, false)).switchedOn).toEqual(
      expect.arrayContaining(["module:pos", "module:kitchen"]),
    );
    expect(await moduleOn("pos")).toBe(true);
  });
});
