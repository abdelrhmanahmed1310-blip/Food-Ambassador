import { describe, expect, it } from "vitest";
import { changedFields, namePeople, peopleIn } from "./changelog-rules";

/** The agent changelog (ADR-264). */
describe("changelog rules", () => {
  it("finds changed fields, arrays and objects included", () => {
    expect(
      changedFields(
        { enabled: false, runHour: 6, warehouseIds: ["a"], limits: { max: "1" }, same: 1 },
        {
          enabled: true,
          runHour: 6,
          warehouseIds: ["a", "b"],
          limits: { max: "1" },
          same: 1,
          added: "x",
        },
      ),
    ).toEqual({
      enabled: { from: false, to: true },
      warehouseIds: { from: ["a"], to: ["a", "b"] },
      added: { from: null, to: "x" },
    });
  });

  it("names people instead of their IDs, wherever they are", () => {
    const changes = {
      kind: "REPLENISHMENT",
      runAs: "0190a1b2-0000-7000-8000-000000000001",
      changed: {
        escalateBackupUserId: { from: "", to: "0190a1b2-0000-7000-8000-000000000002" },
        runHour: { from: 5, to: 6 },
      },
    };
    expect(peopleIn(changes).sort()).toEqual([
      "0190a1b2-0000-7000-8000-000000000001",
      "0190a1b2-0000-7000-8000-000000000002",
    ]);
    expect(
      namePeople(changes, new Map([["0190a1b2-0000-7000-8000-000000000001", "Mona"]])),
    ).toEqual({
      kind: "REPLENISHMENT",
      runAs: "Mona",
      changed: {
        escalateBackupUserId: { from: null, to: "a former member" },
        runHour: { from: 5, to: 6 },
      },
    });
  });
});
