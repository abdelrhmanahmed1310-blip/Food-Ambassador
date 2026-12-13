import { describe, expect, it } from "vitest";
import { proposalValue, tallyValues } from "./value-rules";

describe("agent value (ADR-252)", () => {
  it("values only what a proposal records, and counts the rest", () => {
    expect(proposalValue("CREDIT_REQUEST", { total: "120.50", currency: "SAR" })).toEqual({
      metric: "CREDITS_REQUESTED",
      amount: "120.50",
      currency: "SAR",
    });
    expect(proposalValue("TRANSFER", { value: "80.00", currency: "SAR" })).toMatchObject({
      metric: "STOCK_SAVED",
      amount: "80.00",
    });
    // A cheaper supplier saves per unit: counted, never valued.
    expect(proposalValue("SUPPLIER_SWITCH", { saving: "12.0" })).toEqual({
      metric: "CHEAPER_SUPPLIERS",
    });
    // An amount that isn't a plain decimal is counted without a value.
    expect(proposalValue("PAYOUT_CLAIM", { total: "abc", currency: "SAR" })).toEqual({
      metric: "PAYOUTS_CLAIMED",
    });
    expect(proposalValue("ROSTER_REVIEW", {})).toBeNull();
    expect(proposalValue("FOLLOW_UP", {})).toBeNull();
  });

  it("adds up per metric and per currency, never across currencies", () => {
    expect(
      tallyValues([
        proposalValue("CREDIT_REQUEST", { total: "100.10", currency: "SAR" }),
        proposalValue("CREDIT_REQUEST", { total: "0.20", currency: "SAR" }),
        proposalValue("CREDIT_REQUEST", { total: "5", currency: "EGP" }),
        proposalValue("PRICE_CHANGE", {}),
        null,
      ]),
    ).toEqual([
      {
        metric: "CREDITS_REQUESTED",
        count: 3,
        amounts: [
          { currency: "EGP", amount: "5.00" },
          { currency: "SAR", amount: "100.30" },
        ],
      },
      { metric: "PRICES_FIXED", count: 1, amounts: [] },
    ]);
  });
});
