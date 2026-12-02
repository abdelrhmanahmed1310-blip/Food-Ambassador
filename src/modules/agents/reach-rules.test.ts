import { describe, expect, it } from "vitest";
import type { Grant } from "@/modules/access/authorize";
import { branchReachOf } from "./reach-rules";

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
});
