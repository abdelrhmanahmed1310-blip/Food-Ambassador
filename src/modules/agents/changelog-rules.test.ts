import { describe, expect, it } from "vitest";
import {
  changedFields,
  changeLines,
  namePeople,
  peopleIn,
  showValue,
  undoPlan,
} from "./changelog-rules";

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

describe("changes as lines (ADR-265)", () => {
  it("lists a save's changed fields and who it runs as, nothing else", () => {
    expect(
      changeLines({
        enabled: true,
        runHour: 7,
        runAs: "Mona",
        changed: { runHour: { from: 6, to: 7 }, warehouseIds: { from: [], to: ["a"] } },
      }),
    ).toEqual([
      { field: "runHour", from: 6, to: 7 },
      { field: "warehouseIds", from: [], to: ["a"] },
      { field: "runAs", value: "Mona" },
    ]);
  });

  it("shows other events' facts, and older saves without a field list", () => {
    expect(changeLines({ from: "SUGGEST", to: "ACT", decided: 25 })).toEqual([
      { field: "from", value: "SUGGEST" },
      { field: "to", value: "ACT" },
      { field: "decided", value: 25 },
    ]);
    expect(changeLines({ months: { from: null, to: 24 } })).toEqual([
      { field: "months", from: null, to: 24 },
    ]);
    expect(changeLines(null)).toEqual([]);
  });

  it("writes values short", () => {
    const w = { yes: "Yes", no: "No" };
    expect([
      showValue(null, w),
      showValue("", w),
      showValue(true, w),
      showValue([], w),
      showValue(["a", 2], w),
      showValue({ max: "1" }, w),
      showValue("x".repeat(200), w, 10),
    ]).toEqual(["—", "—", "Yes", "—", "a, 2", '{"max":"1"}', "xxxxxxxxx…"]);
  });
});

describe("undoPlan (ADR-266)", () => {
  const changed = {
    runHour: { from: 6, to: 7 },
    warehouseIds: { from: ["a"], to: ["a", "b"] },
    escalateBackupUserId: { from: null, to: "u" },
  };

  it("puts back what the save changed while it still holds", () => {
    expect(
      undoPlan(changed, {
        runHour: 7,
        warehouseIds: ["a", "b"],
        escalateBackupUserId: "u",
        other: 1,
      }),
    ).toEqual({
      ok: true,
      restore: { runHour: 6, warehouseIds: ["a"], escalateBackupUserId: null },
    });
  });

  it("stops when any of those fields was changed again since", () => {
    expect(
      undoPlan(changed, { runHour: 8, warehouseIds: ["a", "b"], escalateBackupUserId: "u" }),
    ).toEqual({ ok: false, changedSince: ["runHour"] });
  });
});
