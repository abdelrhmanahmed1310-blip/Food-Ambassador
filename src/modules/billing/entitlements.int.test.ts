import { beforeAll, describe, expect, it } from "vitest";
import { updateAgent } from "@/modules/agents/service";
import { featureOn, pathEnabled } from "@/modules/features/access";
import { MODULES, isSwitchableModule } from "@/modules/features/registry";
import {
  getFeatureSettings,
  organizationFeatureOn,
  saveFeatureSettings,
} from "@/modules/features/service";
import { resolveTenantContext, type TenantContext } from "@/modules/tenancy/context";
import { withSystemTx } from "@/server/db/transactions";
import { createTenant, expectAppError } from "../../../test/support/factories";
import { assignPlan, savePlan, savePlanEntitlements, type PlatformOperator } from "./platform";

/** Entitlements: what a plan grants (ADR-327). */

let ctx: TenantContext;
const op: PlatformOperator = {
  id: "00000000-0000-7000-8000-000000000001",
  email: "ops@example.com",
};
const code = `E${Date.now().toString(36).toUpperCase()}`;
const all = MODULES.filter(isSwitchableModule).map((m) => m.key);
const fresh = async () =>
  (await withSystemTx((tx) => resolveTenantContext(tx, ctx.userId, ctx.organizationSlug)))!;
const HR = MODULES.find((m) => m.key === "hr")!.features.find((f) => !f.core)!.key;

beforeAll(async () => {
  ({ ctx } = await createTenant("entitlements"));
});

describe("entitlements (ADR-327)", () => {
  it("grants everything until the operator leaves something out", async () => {
    const plan = await savePlan(op, {
      code,
      name: "Starter",
      currency: "SAR",
      monthlyFee: "0",
      pricing: {},
    });
    expect([plan.excludedModules, plan.excludedAgents]).toEqual([[], []]);
    await assignPlan(op, ctx.organizationId, plan.id);
    ctx = await fresh();
    expect(featureOn(ctx, HR)).toBe(true);

    await savePlanEntitlements(op, plan.id, {
      includedModules: all.filter((k) => k !== "hr"),
      includedAgents: ["REPLENISHMENT"],
    });
    ctx = await fresh();
    expect(featureOn(ctx, HR)).toBe(false);
    expect(pathEnabled(ctx, ctx.organizationSlug, `/o/${ctx.organizationSlug}/hr/employees`)).toBe(
      false,
    );
    expect(await organizationFeatureOn(ctx.organizationId, HR)).toBe(false);
    expect((await getFeatureSettings(ctx)).find((m) => m.key === "hr")?.inPlan).toBe(false);

    // An agent outside the plan cannot be switched on; one inside can.
    const on = { enabled: true, autonomy: "SUGGEST", runHour: "6", settings: {} };
    await expectAppError(updateAgent(ctx, "WIN_BACK", on), "BUSINESS_RULE_VIOLATION");
    await updateAgent(ctx, "REPLENISHMENT", on);
  });

  it("never saves the plan's limits as the organization's own choice", async () => {
    // Saving Settings → Modules with everything the form shows as on.
    const values: Record<string, string> = {};
    for (const m of await getFeatureSettings(ctx)) {
      if (m.inPlan) values[`module:${m.key}`] = "on";
      for (const f of m.features) if (m.inPlan) values[`feature:${f.key}`] = "on";
    }
    await saveFeatureSettings(ctx, values);
    // The plan grants the module again: it is on, as the organization left it.
    const plan = await withSystemTx((tx) => tx.billingPlan.findUniqueOrThrow({ where: { code } }));
    await savePlanEntitlements(op, plan.id, { includedModules: all, includedAgents: [] });
    ctx = await fresh();
    expect(featureOn(ctx, HR)).toBe(true);
  });

  it("refuses to leave out a module that a granted function needs", async () => {
    const plan = await withSystemTx((tx) => tx.billingPlan.findUniqueOrThrow({ where: { code } }));
    await expectAppError(
      savePlanEntitlements(op, plan.id, {
        includedModules: all.filter((k) => k !== "pos"),
        includedAgents: [],
      }),
      "BUSINESS_RULE_VIOLATION",
    );
  });
});
