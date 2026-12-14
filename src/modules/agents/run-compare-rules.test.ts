import { describe, expect, it } from "vitest";
import { compareFindings } from "./run-compare-rules";

/** What changed since the previous run (ADR-260). */
describe("compareFindings", () => {
  const f = (code: string, link?: string, branchId?: string, n = 1) => ({
    code,
    link,
    branchId,
    params: { n },
  });

  it("matches on code, branch and link, whatever the figures", () => {
    const r = compareFindings(
      [f("LOW_STOCK", "p/1", undefined, 5), f("CASH", undefined, "b1"), f("NEW_ONE")],
      [f("LOW_STOCK", "p/1", undefined, 3), f("CASH", undefined, "b2"), f("GONE", "x")],
    );
    expect(r.added.map((x) => x.code)).toEqual(["CASH", "NEW_ONE"]);
    expect(r.still).toEqual([f("LOW_STOCK", "p/1", undefined, 5)]);
    expect(r.resolved.map((x) => [x.code, x.branchId])).toEqual([
      ["CASH", "b2"],
      ["GONE", undefined],
    ]);
  });

  it("matches repeated findings one for one", () => {
    const r = compareFindings([f("A"), f("A"), f("A")], [f("A"), f("A")]);
    expect([r.added.length, r.still.length, r.resolved.length]).toEqual([1, 2, 0]);
    const back = compareFindings([f("A")], [f("A"), f("A")]);
    expect([back.added.length, back.still.length, back.resolved.length]).toEqual([0, 1, 1]);
  });

  it("everything is new without a previous run", () => {
    expect(compareFindings([f("A")], []).added).toHaveLength(1);
  });
});
