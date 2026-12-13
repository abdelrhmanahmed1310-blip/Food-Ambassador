import { describe, expect, it } from "vitest";
import type { Grant } from "@/modules/access/authorize";
import { branchReachOf, runForReach } from "./reach-rules";

const g = (permission: string, scope: Grant["scope"]): Grant =>
  ({ permission, scope, roleKey: "r" }) as Grant;

describe("branch reach (ADR-212)", () => {
  it("is the whole organization with any organization-wide role", () => {
    expect(
      branchReachOf([
        g("pos.sell", { type: "BRANCH", branchId: "b1" }),
        g("pos.sell", { type: "ORGANIZATION" }),
      ]),
    ).toEqual({ all: true });
  });

  it("ignores master-data reads, which every role holds organization-wide", () => {
    expect(
      branchReachOf([
        g("catalog.view", { type: "ORGANIZATION" }),
        g("pos.sell", { type: "BRANCH", branchId: "b1" }),
        g("inventory.count", { type: "WAREHOUSE", warehouseId: "w1" }),
      ]),
    ).toEqual({ all: false, branchIds: ["b1"], warehouseIds: ["w1"] });
  });

  it("shows a person only their branches within an organization run (ADR-214)", () => {
    const run = {
      findings: [{ code: "A", branchId: "b1" }, { code: "B", branchId: "b2" }, { code: "C" }],
      summary: { figures: [{ branchId: "b1" }, { branchId: "b2" }], checked: 2 },
      proposals: [
        { id: "p1", branchId: "b2" },
        { id: "p2", branchId: null },
      ],
    };
    const mine = runForReach(run, ["b1"]);
    expect(mine.findings.map((f) => [f.code, f.index])).toEqual([
      ["A", 0],
      ["C", 2],
    ]);
    expect(mine.summary).toEqual({ figures: [{ branchId: "b1" }], checked: 2 });
    expect(mine.proposals.map((p) => p.id)).toEqual(["p2"]);
    expect(mine.partial).toBe(true);
    const all = runForReach(run, null);
    expect(all.partial).toBe(false);
    expect(all.findings).toHaveLength(3);
    expect(
      runForReach({ ...run, findings: [run.findings[0]], proposals: [], summary: {} }, ["b1"])
        .partial,
    ).toBe(false);
  });
});
