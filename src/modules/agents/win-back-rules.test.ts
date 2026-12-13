import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { lapsedRegulars, lapsedRules } from "./win-back-rules";

/** The win-back agent's rules (ADR-182). */

const guest = (id: string, orders: number, lastVisit: string, consent: boolean, spend = "100") => ({
  customerId: id,
  orders,
  spend: new Decimal(spend),
  lastVisit,
  branchIds: [],
  marketingConsent: consent,
  points: 0,
});

describe("lapsed regulars", () => {
  it("are regulars not seen for the lapsed days but seen within the lost days", () => {
    const rules = lapsedRules({ lapsedDays: 45, lostDays: 180, minOrders: 3 });
    const today = "2026-11-29";
    const r = lapsedRegulars(
      [
        guest("a", 5, "2026-09-01", true), // 89 days: lapsed, reachable
        guest("b", 3, "2026-08-01", false, "250"), // 120 days: lapsed
        guest("c", 8, "2026-11-20", true), // 9 days: still coming
        guest("d", 2, "2026-09-01", true), // too few orders
        guest("e", 6, "2026-03-01", true), // 273 days: lost
      ],
      rules,
      today,
    );
    expect([r.count, r.reachable, r.spend.toString()]).toEqual([2, 1, "350"]);
  });
});
