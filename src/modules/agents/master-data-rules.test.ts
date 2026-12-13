import { describe, expect, it } from "vitest";
import { dataGaps, duplicateGroups, nameKey } from "./master-data-rules";

describe("master data rules (ADR-246)", () => {
  it("compares names without case, punctuation, extra spaces or a plural s", () => {
    expect(nameKey("Basmati  Rice.")).toBe("basmati rice");
    expect(nameKey("basmati rices")).toBe("basmati rice");
    expect(nameKey("Glass")).toBe("glass");
    expect(nameKey("Bus")).toBe("bus");
    expect(nameKey("أُرز")).toBe(nameKey("أرز"));
    expect(nameKey(null)).toBe("");
  });

  it("groups likely duplicates by English name, then Arabic name", () => {
    const groups = duplicateGroups([
      { id: "1", sku: "RICE-B", nameEn: "Basmati rice", nameAr: null },
      { id: "2", sku: "RICE-A", nameEn: "BASMATI RICE", nameAr: null },
      { id: "3", sku: "OIL", nameEn: "Olive oil", nameAr: "زيت زيتون" },
      { id: "4", sku: "OIL-2", nameEn: "Oil, olive", nameAr: "زيت زيتون" },
      { id: "5", sku: "SALT", nameEn: "Salt", nameAr: "ملح" },
    ]);
    expect(groups.map((g) => g.map((p) => p.sku))).toEqual([
      ["OIL", "OIL-2"],
      ["RICE-A", "RICE-B"],
    ]);
  });

  it("finds nothing when every name differs", () => {
    expect(
      duplicateGroups([
        { id: "1", sku: "A", nameEn: "Flour", nameAr: null },
        { id: "2", sku: "B", nameEn: "Sugar", nameAr: null },
      ]),
    ).toEqual([]);
  });

  it("reads a run's catalog gaps, with a total (ADR-248)", () => {
    expect(dataGaps({ noSupplierPrice: 2, noCategory: 3, products: 40 })).toEqual({
      noSupplierPrice: 2,
      unitsNotConvertible: 0,
      noAllergens: 0,
      noCategory: 3,
      duplicateGroups: 0,
      total: 5,
    });
    expect(dataGaps(null).total).toBe(0);
  });
});
