import { describe, expect, it } from "vitest";
import type { Grant } from "@/modules/access/authorize";
import { areaForPath, contextBlock, homeBranchId } from "./context-rules";

const g = (permission: string, scope: Grant["scope"], roleKey = "r"): Grant =>
  ({ permission, scope, roleKey }) as Grant;

describe("assistant context (ADR-306)", () => {
  it("knows the area of a page, the longest match first", () => {
    expect(areaForPath("food-safety/non-conformances/0189")).toBe("NON_CONFORMANCES");
    expect(areaForPath("/o/acme/food-safety/haccp?x=1")).toBe("HACCP");
    expect(areaForPath("food-safety")).toBe("FOOD_SAFETY");
    expect(areaForPath("")).toBe("OVERVIEW");
    expect(areaForPath("suppliers/12/intake/3")).toBe("PURCHASING");
    expect(areaForPath("menuish")).toBe("GENERAL");
    expect(areaForPath(undefined)).toBe("GENERAL");
  });

  it("finds the one branch a person works in, ignoring organization-wide reads", () => {
    const cai = { type: "BRANCH", branchId: "cai" } as const;
    expect(
      homeBranchId([g("foodsafety.record", cai), g("catalog.view", { type: "ORGANIZATION" })]),
    ).toBe("cai");
    expect(
      homeBranchId([
        g("foodsafety.record", cai),
        g("foodsafety.view", { type: "BRANCH", branchId: "giz" }),
      ]),
    ).toBeNull();
    expect(homeBranchId([g("foodsafety.record", { type: "ORGANIZATION" })])).toBeNull();
    expect(homeBranchId([])).toBeNull();
  });

  it("writes plain context facts", () => {
    const text = contextBlock({ area: "HACCP", roles: ["Food Safety / Quality"], branch: "CAI" });
    expect(text).toContain("HACCP plans");
    expect(text).toContain("Their roles: Food Safety / Quality.");
    expect(text).toContain("branch CAI");
    expect(contextBlock({ area: "GENERAL", roles: [], branch: null })).toContain("across branches");
  });
});
