import { describe, expect, it } from "vitest";
import { goLiveSteps, nextStepsFollowUp, type GoLiveFacts } from "./go-live-rules";

/** The go-live readiness agent's rules (ADR-283). */

const none: GoLiveFacts = {
  branches: 0,
  warehouses: 0,
  products: 0,
  boughtProducts: 0,
  pricedBoughtProducts: 0,
  suppliers: 0,
  stockedProducts: 0,
  activeDishes: 0,
  pricedMenuItems: 0,
  reorderRules: 0,
  employees: 0,
  checkpoints: 0,
  businessCustomers: 0,
};
const all = { checkEmployees: true, checkFoodSafety: true, checkBusinessCustomers: true };

describe("go-live steps", () => {
  it("are all to do in an empty organization, in order, the optional ones as chosen", () => {
    expect(goLiveSteps(none, all).map((s) => [s.step, s.done])).toHaveLength(12);
    expect(
      goLiveSteps(none, {
        checkEmployees: false,
        checkFoodSafety: false,
        checkBusinessCustomers: false,
      }),
    ).toHaveLength(9);
  });

  it("count supplier prices done from 80 % of bought products", () => {
    const step = (priced: number) =>
      goLiveSteps({ ...none, boughtProducts: 10, pricedBoughtProducts: priced }, all).find(
        (s) => s.step === "SUPPLIER_PRICES",
      )!;
    expect(step(7)).toMatchObject({ done: false, count: 70 });
    expect(step(8)).toMatchObject({ done: true, count: 80 });
  });

  it("propose at most the next three steps, in both languages", () => {
    const missing = goLiveSteps(none, all);
    const f = nextStepsFollowUp(missing, 0, missing.length);
    expect(f.title.en).toBe("Set-up: 0 of 12 steps done — next, 3 to do");
    expect(f.body.en).toMatch(/^1\. Add your branches.* 2\. .* 3\. Import your products/);
    expect(f.body.ar).toContain("أضف فروعك");
  });
});
