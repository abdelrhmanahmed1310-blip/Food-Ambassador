import { describe, expect, it } from "vitest";
import {
  agentIncluded,
  applyLock,
  entitlementSchema,
  lockedEntries,
  PLAN_MODULES,
} from "./entitlement-rules";

describe("plan entitlements (ADR-317)", () => {
  it("never lets a plan leave out settings or general functions", () => {
    expect(PLAN_MODULES).not.toContain("settings");
    expect(PLAN_MODULES).not.toContain("general");
    expect(PLAN_MODULES).toContain("pos");
  });

  it("includes everything unless restricted", () => {
    expect(lockedEntries(null)).toEqual([]);
    expect(lockedEntries({ restrictModules: false, modules: [] })).toEqual([]);
    expect(agentIncluded(null, "REPLENISHMENT")).toBe(true);
    expect(agentIncluded({ restrictAgents: true, agents: ["FOOD_SAFETY"] }, "REPLENISHMENT")).toBe(
      false,
    );
  });

  it("locks the modules left out and the functions that need them", () => {
    const keep = PLAN_MODULES.filter((k) => k !== "kitchen" && k !== "pos");
    const locked = lockedEntries({ restrictModules: true, modules: keep });
    expect(locked).toEqual(
      expect.arrayContaining(["module:kitchen", "module:pos", "reports.foodCost"]),
    );
    expect(locked).not.toContain("module:safety");
  });

  it("lifts what the previous plan locked and keeps the organization's own choices", () => {
    expect(applyLock(["module:b2b", "module:pos"], ["module:pos"], ["module:hr"]).sort()).toEqual(
      ["module:b2b", "module:hr"].sort(),
    );
  });

  it("reads limits from a form: empty means no limit", () => {
    expect(entitlementSchema.parse({ maxMembers: "", maxBranches: "3" })).toMatchObject({
      maxMembers: null,
      maxBranches: 3,
    });
    expect(entitlementSchema.safeParse({ maxMembers: "0" }).success).toBe(false);
    expect(entitlementSchema.safeParse({ restrictAgents: true, agents: ["NOPE"] }).success).toBe(
      false,
    );
  });
});
