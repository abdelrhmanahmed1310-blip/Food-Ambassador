import { beforeAll, describe, expect, it } from "vitest";
import { updateAgent } from "@/modules/agents/service";
import { getFeatureSettings, saveFeatureSettings } from "@/modules/features/service";
import { createInvitation } from "@/modules/members/service";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { PLAN_MODULES } from "./entitlement-rules";
import { assignPlan, savePlan, type PlatformOperator } from "./platform";

/** Plan entitlements (ADR-317). */

const op: PlatformOperator = {
  id: "00000000-0000-7000-8000-000000000001",
  email: "ops@example.com",
};
const code = `E${Date.now().toString(36).toUpperCase()}`;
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

const plan = (over: Record<string, unknown>) =>
  savePlan(op, { code, name: "Starter", currency: "SAR", monthlyFee: "0", ...over });
const moduleState = async (key: string) =>
  (await getFeatureSettings(ctx)).find((m) => m.key === key);
const agent = { enabled: true, autonomy: "SUGGEST", runHour: "6", settings: {} };

beforeAll(async () => {
  ({ ctx } = await createTenant("entitlements"));
});

describe("plan entitlements (ADR-317)", () => {
  it("restricts nothing by default", async () => {
    const p = await plan({});
    await assignPlan(op, ctx.organizationId, p.id);
    expect((await moduleState("pos"))?.on).toBe(true);
  });

  it("switches off the modules a plan leaves out, which the organization cannot switch back on", async () => {
    // The organization hides B2B itself first.
    const form = Object.fromEntries(
      (await getFeatureSettings(ctx)).flatMap((m) => [
        ...(m.key === "b2b" ? [] : [[`module:${m.key}`, "on"]]),
        ...m.features.map((f) => [`feature:${f.key}`, "on"]),
      ]),
    );
    await saveFeatureSettings(ctx, form);
    await plan({
      restrictModules: true,
      modules: PLAN_MODULES.filter((k) => k !== "pos" && k !== "kitchen"),
    });
    expect(await moduleState("pos")).toMatchObject({ on: false, notInPlan: true });
    expect(await moduleState("kitchen")).toMatchObject({ on: false, notInPlan: true });
    // Trying to switch it back on in Settings → Modules does nothing.
    await saveFeatureSettings(ctx, { ...form, "module:pos": "on", "module:kitchen": "on" });
    expect((await moduleState("pos"))?.on).toBe(false);
    // A plan that includes them again lifts the lock; the organization's own choice (B2B off) stays.
    await plan({ restrictModules: false });
    expect(await moduleState("pos")).toMatchObject({ on: true, notInPlan: false });
    expect((await moduleState("b2b"))?.on).toBe(false);
  });

  it("refuses agents the plan leaves out, and stops those already on", async () => {
    await updateAgent(ctx, "FOOD_SAFETY", agent);
    await plan({ restrictAgents: true, agents: ["REPLENISHMENT"] });
    const fs = await getDb().agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
    });
    expect(fs.enabled).toBe(false);
    await expectRule(updateAgent(ctx, "FOOD_SAFETY", agent), "AGENT_NOT_IN_PLAN");
    const audit = await getDb().auditEvent.findFirst({
      where: {
        organizationId: ctx.organizationId,
        action: "organization.plan_entitlements_applied",
      },
      orderBy: { occurredAt: "desc" },
    });
    expect(audit?.changes).toMatchObject({ agentsStopped: ["FOOD_SAFETY"] });
  });

  it("holds members and branches to the plan's limits; no plan, no limits", async () => {
    await plan({ restrictAgents: false, maxMembers: "2", maxBranches: "1" });
    await createBranch(ctx, { code: "B1", name: "One", type: "RESTAURANT" });
    await expectRule(
      createBranch(ctx, { code: "B2", name: "Two", type: "RESTAURANT" }),
      "PLAN_BRANCH_LIMIT",
    );
    // The owner is one member; one invitation fills the second place.
    const roleId = (
      await getDb().role.findUniqueOrThrow({
        where: { organizationId_key: { organizationId: ctx.organizationId, key: "cashier" } },
      })
    ).id;
    await createInvitation(ctx, { email: "a@example.com", roleId });
    await expectRule(
      createInvitation(ctx, { email: "b@example.com", roleId }),
      "PLAN_MEMBER_LIMIT",
    );
    await assignPlan(op, ctx.organizationId, null);
    await createBranch(ctx, { code: "B2", name: "Two", type: "RESTAURANT" });
  });
});
