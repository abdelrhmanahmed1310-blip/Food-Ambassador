import { describe, expect, it } from "vitest";
import { roleOfPath, routeQuestion, TOPIC_ROLES } from "./hub-rules";
import { ROLE_KEYS } from "./roles";

/** Intelligence Hub routing (ADR-325). */

describe("Intelligence Hub routing (ADR-325)", () => {
  it("routes a question by its words, in English or Arabic, or to every role", () => {
    expect(routeQuestion("Why is food cost above target?")).toBe("FOOD_COST");
    expect(routeQuestion("Too much waste and expired stock")).toBe("WASTE");
    expect(routeQuestion("لماذا ارتفعت تكلفة الغذاء؟")).toBe("FOOD_COST");
    expect(routeQuestion("How are we doing?")).toBe("GENERAL");
    expect(TOPIC_ROLES.GENERAL).toEqual(ROLE_KEYS);
    // The brief's example: food cost asks these four roles, cost controller first.
    expect(TOPIC_ROLES.FOOD_COST).toEqual([
      "FOOD_COST",
      "PROCUREMENT",
      "CULINARY_MENU",
      "OPERATIONS",
    ]);
  });

  it("gives attention items to the role whose area they point at", () => {
    expect(roleOfPath("/food-safety/equipment")).toBe("MAINTENANCE");
    expect(roleOfPath("/food-safety/haccp")).toBe("FOOD_SAFETY");
    expect(roleOfPath("/purchasing/payables")).toBe("FINANCE");
    expect(roleOfPath("/purchasing/orders?status=PENDING_APPROVAL")).toBe("PROCUREMENT");
    expect(roleOfPath("/recipes/labels/abc")).toBe("REGULATORY");
    expect(roleOfPath("/food-safetyx")).toBeNull();
    expect(roleOfPath("/hr/leave")).toBeNull();
  });
});
