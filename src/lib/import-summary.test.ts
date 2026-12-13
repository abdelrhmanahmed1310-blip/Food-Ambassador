import { describe, expect, it } from "vitest";
import { summarizeImportProblems } from "./import-summary";

describe("summarizeImportProblems (ADR-242)", () => {
  it("groups the same problem across rows, counting the values found", () => {
    const allowed = ["NONE", "LOT", "LOT_AND_EXPIRY"];
    const problems = [
      ...Array.from({ length: 3 }, (_, i) => ({
        row: i + 1,
        column: "lot_tracking",
        message: "csvInvalidChoice",
        value: i === 0 ? "Maybe" : "Sometimes",
        allowed,
      })),
      { row: 2, column: "sku", message: "skuTaken" },
    ];
    expect(summarizeImportProblems(problems)).toEqual([
      {
        column: "lot_tracking",
        message: "csvInvalidChoice",
        rows: 3,
        firstRow: 1,
        values: [
          { value: "Sometimes", count: 2 },
          { value: "Maybe", count: 1 },
        ],
        allowed,
      },
      { column: "sku", message: "skuTaken", rows: 1, firstRow: 2, values: [], allowed: undefined },
    ]);
  });

  it("keeps at most the given number of example values", () => {
    const problems = ["a", "b", "c"].map((value, i) => ({
      row: i + 1,
      column: "type",
      message: "csvInvalidChoice",
      value,
    }));
    expect(summarizeImportProblems(problems, 2)[0]!.values).toHaveLength(2);
  });
});
