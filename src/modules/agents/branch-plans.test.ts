import { describe, expect, it } from "vitest";
import {
  branchPlans,
  branchRunHours,
  mergeResults,
  planBranchWhere,
  scopedSettings,
} from "./branch-plans";
import { readSettings } from "./rules";

const A = "00000000-0000-7000-8000-00000000000a";
const B = "00000000-0000-7000-8000-00000000000b";
const C = "00000000-0000-7000-8000-00000000000c";

describe("per-branch plans (ADR-190)", () => {
  it("runs the other branches with the organization's settings, each overridden branch with its own", () => {
    const s = readSettings("FOOD_SAFETY", {
      complianceBelowPercent: "80",
      branchOverrides: [
        { branchId: A, off: "on" },
        { branchId: B, complianceBelowPercent: "95" },
      ],
    });
    const plans = branchPlans(s);
    expect(plans.map((p) => [p.branchIds, p.skipBranchIds, p.complianceBelowPercent])).toEqual([
      [[], [A, B], 80],
      [[B], [], 95],
    ]);
    // Unset fields keep the organization's value.
    expect(plans[1].expiringWithinDays).toBe(2);
  });
  it("leaves out an override for a branch the agent does not look at", () => {
    const s = readSettings("DAILY_CLOSE", {
      branchIds: [C],
      branchOverrides: [{ branchId: B, voidAlertPercent: "1" }],
    });
    expect(branchPlans(s).map((p) => [p.branchIds, p.skipBranchIds])).toEqual([[[C], [B]]]);
  });
  it("refuses the same branch twice and keeps no overrides by default", () => {
    expect(readSettings("LABOUR_SALES", {}).branchOverrides).toEqual([]);
    // Invalid settings fall back to the defaults.
    expect(
      readSettings("LABOUR_SALES", {
        branchOverrides: [{ branchId: A }, { branchId: A, labourTargetPercent: "30" }],
      }).branchOverrides,
    ).toEqual([]);
  });
});

describe("merging plan results (ADR-190)", () => {
  it("adds counts, joins lists and orders findings by severity", () => {
    const f = (severity: "CRITICAL" | "WARNING" | "INFO", code: string) => ({
      severity,
      code,
      params: {},
    });
    const merged = mergeResults([
      {
        summary: { branches: 2, figures: [1], label: "x" },
        findings: [f("INFO", "a"), f("WARNING", "b")],
        proposals: [1],
      },
      {
        summary: { branches: 1, figures: [2], label: "y" },
        findings: [f("CRITICAL", "c"), f("INFO", "d")],
        proposals: [2],
      },
    ]);
    expect(merged.summary).toEqual({ branches: 3, figures: [1, 2], label: "x" });
    expect(merged.findings.map((x) => x.code)).toEqual(["c", "b", "a", "d"]);
    expect(merged.proposals).toEqual([1, 2]);
  });
});

describe("branch where-clause (ADR-190)", () => {
  it("keeps chosen branches within the person's access, never widening it", () => {
    expect(planBranchWhere({ branchIds: [A], skipBranchIds: [B] }, [A, C])).toEqual({
      AND: [{ id: { in: [A] } }, { id: { in: [A, C] } }, { id: { notIn: [B] } }],
    });
    expect(planBranchWhere({ branchIds: [] }, "all")).toEqual({ AND: [] });
  });
});

describe("branches at their own hour (ADR-208)", () => {
  const s = readSettings("DAILY_CLOSE", {
    branchOverrides: [
      { branchId: A, runHour: "3" },
      { branchId: B, cashTolerance: "1" },
      { branchId: C, off: true, runHour: "4" },
    ],
  });
  it("lists only switched-on branches with an hour", () => {
    expect(branchRunHours(s)).toEqual([{ branchId: A, runHour: 3 }]);
  });
  it("runs one branch alone with its own settings, and the rest without it", () => {
    const own = scopedSettings(s, { branchId: A });
    expect(branchPlans(own).map((p) => [p.branchIds, p.skipBranchIds])).toEqual([
      [[A], [A]],
      [[A], []],
    ]);
    const rest = scopedSettings(s, { rest: true });
    expect(branchPlans(rest).map((p) => [p.branchIds, p.skipBranchIds])).toEqual([
      [[], [A, B, C]],
      [[B], []],
    ]);
  });
});
