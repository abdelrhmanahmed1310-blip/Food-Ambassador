import { describe, expect, it } from "vitest";
import {
  goLiveChecks,
  profileSchema,
  recommendedAgents,
  recommendedFigures,
  recommendedModules,
  roadmap,
} from "./rules";

describe("onboarding wizard (ADR-315)", () => {
  it("needs only the industry and a country; the rest can wait", () => {
    expect(profileSchema.parse({ industry: "RESTAURANT_CAFE", countries: "sa, eg" })).toMatchObject(
      {
        countries: ["SA", "EG"],
        challenges: [],
      },
    );
    expect(profileSchema.safeParse({ industry: "RESTAURANT_CAFE", countries: "" }).success).toBe(
      false,
    );
    expect(profileSchema.safeParse({ industry: "BAKERY", countries: "SA" }).success).toBe(false);
    expect(
      profileSchema.parse({
        industry: "RETAILER",
        countries: ["AE"],
        challenges: ["WASTE", "WASTE"],
      }).challenges,
    ).toEqual(["WASTE"]);
  });

  it("recommends modules that fit the business", () => {
    expect(recommendedModules({ industry: "DISTRIBUTOR", employeesBand: "11_50" }).sort()).toEqual(
      [
        "agents",
        "b2b",
        "catalog",
        "finance",
        "hr",
        "inventory",
        "purchasing",
        "reports",
        "safety",
      ].sort(),
    );
    expect(recommendedModules({ industry: "RESTAURANT_CAFE", employeesBand: "1_10" })).toContain(
      "pos",
    );
    expect(recommendedModules({ industry: "CONSULTANT" })).not.toContain("inventory");
  });

  it("recommends the go-live agent first, then the stated challenges, then the industry's, at most 8", () => {
    const a = recommendedAgents({
      industry: "RESTAURANT_CAFE",
      challenges: ["LABOUR_COST", "WASTE"],
    });
    expect(a.slice(0, 3)).toEqual(["GO_LIVE", "LABOUR_SALES", "WASTE_EXPIRY"]);
    expect(a.length).toBeLessThanOrEqual(8);
    expect(new Set(a).size).toBe(a.length);
  });

  it("picks figures and go-live checks by industry and size", () => {
    expect(recommendedFigures({ industry: "MANUFACTURER", employeesBand: "51_200" })).toEqual(
      expect.arrayContaining(["FOOD_COST", "SCARS_OVERDUE", "TRAINING_COMPLIANCE"]),
    );
    expect(goLiveChecks({ industry: "DISTRIBUTOR", employeesBand: "1_10" })).toEqual({
      checkEmployees: false,
      checkFoodSafety: true,
      checkBusinessCustomers: true,
    });
  });

  it("spreads the steps that apply over four weeks, done from the data", () => {
    const steps = (
      [
        "BRANCHES",
        "WAREHOUSES",
        "PRODUCTS",
        "SUPPLIERS",
        "SUPPLIER_PRICES",
        "RECIPES",
        "MENU",
      ] as const
    ).map((step, i) => ({
      step,
      done: i === 0,
      link: step.toLowerCase(),
    }));
    const r = roadmap("DISTRIBUTOR", steps, {
      profileComplete: true,
      requirements: 0,
      agentsOn: 1,
      schedules: 0,
    });
    // No recipes or menu for a distributor.
    expect(
      r.filter((x) => x.kind === "STEP").map((x) => (x.kind === "STEP" ? x.step : "")),
    ).toEqual(["BRANCHES", "WAREHOUSES", "PRODUCTS", "SUPPLIERS", "SUPPLIER_PRICES"]);
    expect(r.find((x) => x.kind === "STEP" && x.step === "SUPPLIER_PRICES")?.week).toBe(2);
    expect(r[0]).toMatchObject({ kind: "TASK", task: "COMPLETE_PROFILE", done: true, week: 1 });
    expect(r.at(-1)?.week).toBe(4);
  });
});
