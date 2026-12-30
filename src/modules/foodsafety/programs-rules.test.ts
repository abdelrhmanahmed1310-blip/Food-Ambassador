import { describe, expect, it } from "vitest";
import {
  approvalProblems,
  checkSchema,
  devicesDue,
  lineSchema,
  parameterSchema,
  riskOf,
  specSchema,
} from "./programs-rules";

/** Food safety programs (ADR-318 to ADR-320). */

const issues = (r: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
  r.success ? [] : r.error!.issues.map((i) => i.message);

describe("product specification rules (ADR-318)", () => {
  it("asks how a shelf life was set, and for evidence when validated", () => {
    expect(issues(specSchema.safeParse({ shelfLifeDays: "10" }))).toEqual([
      "shelfLifeBasisRequired",
    ]);
    expect(
      issues(specSchema.safeParse({ shelfLifeDays: "10", shelfLifeBasis: "VALIDATED" })),
    ).toEqual(["shelfLifeEvidenceRequired"]);
    expect(
      specSchema.safeParse({
        shelfLifeDays: "10",
        shelfLifeBasis: "VALIDATED",
        shelfLifeEvidence: "Study 12",
      }).success,
    ).toBe(true);
    expect(specSchema.safeParse({}).success).toBe(true);
  });

  it("needs a limit or a criterion on a parameter, with the minimum not above the maximum", () => {
    expect(issues(parameterSchema.safeParse({ category: "MICRO", name: "Listeria" }))).toEqual([
      "specLimitRequired",
    ]);
    expect(
      parameterSchema.safeParse({ category: "MICRO", name: "Listeria", target: "absent in 25 g" })
        .success,
    ).toBe(true);
    expect(
      issues(
        parameterSchema.safeParse({
          category: "CHEMICAL",
          name: "pH",
          minValue: "5",
          maxValue: "4.2",
        }),
      ),
    ).toEqual(["minAboveMax"]);
    expect(
      issues(parameterSchema.safeParse({ category: "CHEMICAL", name: "pH", minValue: "abc" })),
    ).toContain("invalidNumber");
  });
});

describe("pest control rules (ADR-319)", () => {
  it("names the pest when there is activity, and a sighting always records activity", () => {
    expect(
      issues(checkSchema.safeParse({ deviceId: "d", checkedOn: "2026-12-01", activity: "HIGH" })),
    ).toEqual(["pestRequired"]);
    expect(
      issues(checkSchema.safeParse({ branchId: "b", checkedOn: "2026-12-01", activity: "NONE" })),
    ).toEqual(["sightingNeedsActivity"]);
    expect(
      checkSchema.safeParse({ deviceId: "d", checkedOn: "2026-12-01", activity: "NONE" }).success,
    ).toBe(true);
  });

  it("lists devices past their interval, never-checked ones first", () => {
    const due = devicesDue(
      [
        { id: "a", code: "A", checkEveryDays: 30, lastCheckedOn: "2026-12-20" },
        { id: "b", code: "B", checkEveryDays: 7, lastCheckedOn: "2026-12-01" },
        { id: "c", code: "C", checkEveryDays: 30, lastCheckedOn: null },
      ],
      "2026-12-30",
    );
    expect(due.map((d) => [d.code, d.overdueDays])).toEqual([
      ["C", null],
      ["B", 22],
    ]);
  });
});

describe("fraud and defense rules (ADR-320)", () => {
  it("scores likelihood × impact on the stated matrix", () => {
    expect([
      riskOf(1, 4),
      riskOf(1, 5),
      riskOf(3, 3),
      riskOf(2, 5),
      riskOf(3, 5),
      riskOf(5, 5),
    ]).toEqual([
      { score: 4, band: "LOW" },
      { score: 5, band: "MEDIUM" },
      { score: 9, band: "MEDIUM" },
      { score: 10, band: "HIGH" },
      { score: 15, band: "CRITICAL" },
      { score: 25, band: "CRITICAL" },
    ]);
  });

  it("asks for both residual scores, and for controls on high threats before approval", () => {
    expect(
      issues(
        lineSchema.safeParse({
          threat: "SUBSTITUTION",
          description: "x",
          likelihood: "2",
          impact: "2",
          residualLikelihood: "1",
        }),
      ),
    ).toEqual(["residualBoth"]);
    expect(approvalProblems([])).toEqual(["NO_LINES"]);
    expect(approvalProblems([{ likelihood: 4, impact: 3, controls: null }])).toEqual([
      "HIGH_WITHOUT_CONTROLS",
    ]);
    expect(approvalProblems([{ likelihood: 4, impact: 3, controls: "Supplier audit" }])).toEqual(
      [],
    );
    expect(approvalProblems([{ likelihood: 2, impact: 2, controls: null }])).toEqual([]);
  });
});
