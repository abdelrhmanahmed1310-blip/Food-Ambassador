import { describe, expect, it } from "vitest";
import { recommendationSchema, stage } from "./rules";

/** Recommendation rules (ADR-323). */

const base = {
  issue: "Food cost rose",
  evidence: "Food cost 34% in November against 30% in October",
  businessImpact: "About 4 points of margin",
  risk: "HIGH",
  action: "Re-cost the top ten dishes",
  ownerUserId: "u1",
  dueOn: "2027-01-31",
  successKpi: "Food cost below 31% for two months",
};
const issues = (v: unknown) => {
  const r = recommendationSchema.safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("recommendation rules (ADR-323)", () => {
  it("needs someone or an agent responsible, and a currency with a benefit", () => {
    expect(issues(base)).toEqual([]);
    expect(issues({ ...base, ownerUserId: "" })).toEqual(["ownerRequired"]);
    expect(issues({ ...base, ownerUserId: "", ownerAgent: "REPLENISHMENT" })).toEqual([]);
    expect(issues({ ...base, estimatedBenefit: "500" })).toEqual(["required"]);
    expect(issues({ ...base, estimatedBenefit: "-1", currency: "SAR" })).toEqual(["invalidNumber"]);
  });

  it("links evidence only to pages inside the app", () => {
    expect(
      recommendationSchema.parse({ ...base, evidencePath: "/food-safety/issues" }).evidencePath,
    ).toBe("food-safety/issues");
    expect(issues({ ...base, evidencePath: "https://example.com" })).toEqual(["invalidPath"]);
    expect(issues({ ...base, evidencePath: "a//b" })).toEqual(["invalidPath"]);
  });

  it("treats a root cause as a hypothesis unless said otherwise", () => {
    expect(
      recommendationSchema.parse({ ...base, rootCauseHypothesis: "on" }).rootCauseHypothesis,
    ).toBe(true);
    expect(recommendationSchema.parse(base).rootCauseHypothesis).toBe(false);
  });

  it("names the stage", () => {
    const s = (a: string, i: string, e: string) =>
      stage({ approvalStatus: a, implementationStatus: i, effectiveness: e });
    expect(s("PENDING", "NOT_STARTED", "PENDING")).toBe("AWAITING_APPROVAL");
    expect(s("APPROVED", "IN_PROGRESS", "PENDING")).toBe("IN_PROGRESS");
    expect(s("APPROVED", "DONE", "PENDING")).toBe("AWAITING_VERIFICATION");
    expect(s("APPROVED", "DONE", "NOT_EFFECTIVE")).toBe("NOT_EFFECTIVE");
    expect(s("APPROVED", "CANCELLED", "PENDING")).toBe("CANCELLED");
  });
});
