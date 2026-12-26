import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { compareNutrition, unitFactor, valuesFromResults } from "./lab-rules";

describe("lab-measured nutrition (ADR-312)", () => {
  it("accepts grams, milligrams, kcal and kJ per 100, and nothing else", () => {
    expect(unitFactor("fat", "g/100 g")?.toFixed()).toBe("1");
    expect(unitFactor("sodium", "mg/100g")?.toFixed()).toBe("0.001");
    expect(unitFactor("energyKcal", "kcal/100g")?.toFixed()).toBe("1");
    expect(unitFactor("energyKcal", "kJ")).toBeNull();
    expect(unitFactor("fat", "%")).toBeNull();
    expect(unitFactor("fat", null)).toBeNull();
  });

  it("takes values as reported and lists the results it cannot use", () => {
    const { values, problems } = valuesFromResults([
      { parameter: "Fat", nutrient: "fat", value: "4.2", unit: "g/100g" },
      { parameter: "Sodium", nutrient: "sodium", value: "320", unit: "mg/100g" },
      { parameter: "Fat (2)", nutrient: "fat", value: "4.4", unit: "g" },
      { parameter: "Protein", nutrient: "protein", value: "6", unit: "%" },
      { parameter: "Fibre", nutrient: "fibre", value: null, unit: "g" },
      { parameter: "Listeria", nutrient: null, value: null, unit: null },
    ]);
    expect(values).toEqual({ fat: "4.2", sodium: "0.32" });
    expect(problems.map((p) => [p.parameter, p.reason])).toEqual([
      ["Fat (2)", "DUPLICATE"],
      ["Protein", "UNIT"],
      ["Fibre", "NO_VALUE"],
    ]);
  });

  it("compares measured with calculated values without judging them", () => {
    const calc = Object.fromEntries(
      [
        "energyKcal",
        "energyKj",
        "fat",
        "saturatedFat",
        "carbohydrate",
        "sugars",
        "fibre",
        "protein",
        "salt",
        "sodium",
      ].map((n) => [n, null]),
    ) as Parameters<typeof compareNutrition>[0] & object;
    calc.fat = new Decimal("5");
    calc.salt = new Decimal("0");
    expect(compareNutrition(calc, { fat: "4.2", salt: "0.1", protein: "6" })).toEqual([
      { nutrient: "fat", calculated: "5", measured: "4.2", difference: "-0.8", percent: "-16" },
      { nutrient: "protein", calculated: null, measured: "6", difference: null, percent: null },
      { nutrient: "salt", calculated: "0", measured: "0.1", difference: "0.1", percent: null },
    ]);
  });
});
