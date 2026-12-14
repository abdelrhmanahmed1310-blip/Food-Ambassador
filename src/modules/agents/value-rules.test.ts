import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { branchTargets, proposalValue, tallyValues, targetProgress } from "./value-rules";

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

describe("targetProgress (ADR-261)", () => {
  const lines = [
    {
      metric: "STOCK_SAVED" as const,
      count: 2,
      amounts: [
        { currency: "SAR", amount: "150.00" },
        { currency: "USD", amount: "99.00" },
      ],
    },
  ];

  it("counts only the target's currency, rounded down", () => {
    expect(targetProgress({ amount: "400", currency: "SAR" }, "STOCK_SAVED", lines)).toEqual({
      achieved: "150.00",
      percent: 37,
      met: false,
    });
  });

  it("may pass the target, and is zero without amounts", () => {
    expect(targetProgress({ amount: "100", currency: "SAR" }, "STOCK_SAVED", lines)).toEqual({
      achieved: "150.00",
      percent: 150,
      met: true,
    });
    expect(targetProgress({ amount: "100", currency: "SAR" }, "CREDITS_REQUESTED", lines)).toEqual({
      achieved: "0.00",
      percent: 0,
      met: false,
    });
  });
});

describe("branchTargets (ADR-263)", () => {
  const D = (v: string) => new Decimal(v);
  const sales = [
    { branchId: "a", branch: "AAA", sales: D("600") },
    { branchId: "b", branch: "BBB", sales: D("300") },
    { branchId: "c", branch: "CCC", sales: D("100") },
    { branchId: "d", branch: "DDD", sales: D("0") },
  ];

  it("splits the target by sales share, exactly, with recorded progress where traceable", () => {
    const r = branchTargets({
      target: { amount: "100.01", currency: "SAR" },
      metric: "STOCK_SAVED",
      sales,
      branchLines: new Map([
        [
          "a",
          [
            {
              metric: "STOCK_SAVED" as const,
              count: 1,
              amounts: [{ currency: "SAR", amount: "90.00" }],
            },
          ],
        ],
      ]),
    });
    expect(r.map((x) => [x.branch, x.salesShare, x.target, x.achieved, x.percent, x.met])).toEqual([
      ["AAA", "60.0", "60.01", "90.00", 149, true],
      ["BBB", "30.0", "30.00", "0.00", 0, false],
      ["CCC", "10.0", "10.00", "0.00", 0, false],
    ]);
  });

  it("gives only the estimated share for organization-wide metrics, and nothing without sales", () => {
    const r = branchTargets({
      target: { amount: "50", currency: "SAR" },
      metric: "CREDITS_REQUESTED",
      sales,
      branchLines: new Map(),
    });
    expect(r[0]).toMatchObject({ target: "30.00", achieved: null, percent: null, met: null });
    expect(
      branchTargets({
        target: { amount: "50", currency: "SAR" },
        metric: "STOCK_SAVED",
        sales: [],
        branchLines: new Map(),
      }),
    ).toEqual([]);
  });
});
