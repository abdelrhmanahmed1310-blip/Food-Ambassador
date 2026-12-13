import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { payoutClaim } from "./payout-claim-rules";

const d = (v: string) => new Decimal(v);

describe("delivery payout claims (ADR-205)", () => {
  const base = {
    lines: [
      { match: "MATCHED", order: "HS-1", gross: d("50"), recordedTotal: d("50") },
      { match: "AMOUNT_DIFFERS", order: "HS-2", gross: d("40"), recordedTotal: d("45.50") },
      // Paid more than recorded: nothing to claim.
      { match: "AMOUNT_DIFFERS", order: "HS-3", gross: d("30"), recordedTotal: d("28") },
      { match: "ADJUSTMENT", order: null, gross: d("0"), recordedTotal: null },
    ],
    unpaid: [{ order: "HS-9", total: d("62") }],
    gross: d("120"),
    commissionAndFees: d("30"),
    net: d("90"),
    received: d("85"),
  };
  it("claims missing and short orders, excess commission and a short bank transfer", () => {
    const c = payoutClaim(base, 20);
    expect(c.items.map((i) => [i.reason, i.amount.toFixed(2)])).toEqual([
      ["MISSING", "62.00"],
      ["SHORT", "5.50"],
      // 25 % charged against 20 % agreed, on 120 gross.
      ["COMMISSION", "6.00"],
      ["BANK_SHORT", "5.00"],
    ]);
    expect(c.total.toFixed(2)).toBe("78.50");
  });
  it("checks commission only against an agreed rate, and the bank only when entered", () => {
    const c = payoutClaim({ ...base, received: null }, null);
    expect(c.items.map((i) => i.reason)).toEqual(["MISSING", "SHORT"]);
  });
  it("claims nothing for a clean payout", () => {
    const clean = payoutClaim(
      {
        lines: [{ match: "MATCHED", order: "HS-1", gross: d("50"), recordedTotal: d("50") }],
        unpaid: [],
        gross: d("50"),
        commissionAndFees: d("10"),
        net: d("40"),
        received: d("40"),
      },
      25,
    );
    expect([clean.items, clean.total.toFixed(2)]).toEqual([[], "0.00"]);
  });
});
