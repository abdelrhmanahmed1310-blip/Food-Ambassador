import { describe, expect, it } from "vitest";
import {
  computeStatement,
  crossedThreshold,
  invoiceTitle,
  isListedEmail,
  nextNumber,
  overdueWeek,
  profileSchema,
  taxInCredit,
  paymentPosition,
  planSchema,
  taxSchema,
  withTax,
} from "./rules";

/** Plans and statements (ADR-147). */

describe("billing rules", () => {
  it("reads a plan the operator entered, with no price unless one is given", () => {
    const plan = planSchema.parse({
      code: "pro",
      name: "Pro",
      currency: "sar",
      monthlyFee: "499",
      pricing: {
        "agent.actions": { included: "100", unitPrice: "0.5" },
        "ai.input_tokens": { unitPrice: "12", per: "1000000" },
      },
    });
    expect(plan).toMatchObject({ code: "PRO", currency: "SAR" });
    expect(plan.pricing["agent.actions"]).toEqual({ included: 100, unitPrice: "0.5", per: 1 });
    expect(plan.pricing["ai.input_tokens"]).toEqual({ included: 0, unitPrice: "12", per: 1000000 });
    expect(
      planSchema.safeParse({ code: "X", name: "x", currency: "SAR", monthlyFee: "-1" }).success,
    ).toBe(false);
    expect(
      planSchema.safeParse({
        code: "X",
        name: "x",
        currency: "SAR",
        monthlyFee: "1",
        pricing: { "agent.actions": { per: "7" } },
      }).success,
    ).toBe(false);
  });

  it("charges the fee and what is used beyond what is included, per line, to the cent", () => {
    const s = computeStatement(
      {
        monthlyFee: "499.0000",
        pricing: {
          "agent.actions": { included: 100, unitPrice: "0.5", per: 1 },
          "ai.input_tokens": { included: 1_000_000, unitPrice: "12", per: 1_000_000 },
          "mcp.calls": { included: 0, unitPrice: "0.001", per: 1 },
        },
      },
      { "agent.actions": 130, "ai.input_tokens": 2_500_000, "mcp.calls": 1234, "agent.runs": 30 },
    );
    expect(s.lines.map((l) => [l.kind, l.metric, l.billable, l.amount])).toEqual([
      ["FEE", null, 0, "499.00"],
      ["USAGE", "agent.runs", 0, "0.00"], // used, not priced: listed at no charge
      ["USAGE", "agent.actions", 30, "15.00"],
      ["USAGE", "ai.input_tokens", 1_500_000, "18.00"],
      ["USAGE", "mcp.calls", 1234, "1.23"],
    ]);
    expect(s.total).toBe("533.23");
    // Nothing used and nothing priced: just the fee.
    expect(computeStatement({ monthlyFee: "0", pricing: {} }, {})).toEqual({
      lines: [expect.objectContaining({ kind: "FEE", amount: "0.00" })],
      total: "0.00",
    });
  });

  it("knows operators by email and warns at 80 % and at the limit", () => {
    expect(isListedEmail(" Ops@Example.com, b@x.io ", "ops@example.com")).toBe(true);
    expect(isListedEmail(undefined, "ops@example.com")).toBe(false);
    expect(isListedEmail("", "")).toBe(false);
    expect([
      crossedThreshold(79, 100),
      crossedThreshold(80, 100),
      crossedThreshold(100, 100),
      crossedThreshold(5, null),
      crossedThreshold(0, 0),
    ]).toEqual([null, 80, 100, null, 100]);
  });
});

describe("tax and payments (ADR-166)", () => {
  it("reads the operator's tax: both or neither, up to 100 %", () => {
    expect(taxSchema.parse({ label: "", percent: "" })).toBeNull();
    expect(taxSchema.parse({ label: "VAT 15%", percent: "15" })).toEqual({
      label: "VAT 15%",
      percent: "15.0000",
    });
    expect(taxSchema.safeParse({ label: "VAT", percent: "" }).success).toBe(false);
    expect(taxSchema.safeParse({ label: "", percent: "5" }).success).toBe(false);
    expect(taxSchema.safeParse({ label: "VAT", percent: "100.5" }).success).toBe(false);
    expect(taxSchema.safeParse({ label: "VAT", percent: "-1" }).success).toBe(false);
  });

  it("adds tax on the subtotal, rounded half up to the cent", () => {
    expect(withTax("505", { label: "VAT 15%", percent: "15.0000" })).toEqual({
      subtotal: "505.00",
      taxLabel: "VAT 15%",
      taxPercent: "15.0000",
      taxAmount: "75.75",
      total: "580.75",
    });
    expect(withTax("0.03", { label: "VAT", percent: "50" }).taxAmount).toBe("0.02");
    expect(withTax("10", null)).toEqual({
      subtotal: "10.00",
      taxLabel: null,
      taxPercent: null,
      taxAmount: "0.00",
      total: "10.00",
    });
  });

  it("works out paid, balance, status and overdue from payments not voided", () => {
    const pay = (amount: string, voided = false) => ({ amount, voided });
    expect(paymentPosition("100", [], "2026-12-15", "2026-12-01")).toEqual({
      paid: "0.00",
      credited: "0.00",
      balance: "100.00",
      status: "UNPAID",
      overdue: false,
    });
    expect(
      paymentPosition("100", [pay("40"), pay("60", true)], "2026-12-15", "2026-12-16"),
    ).toEqual({
      paid: "40.00",
      credited: "0.00",
      balance: "60.00",
      status: "PART_PAID",
      overdue: true,
    });
    expect(paymentPosition("100", [pay("100")], "2026-12-15", "2026-12-16")).toMatchObject({
      status: "PAID",
      overdue: false,
    });
    expect(paymentPosition("0", [], null, "2026-12-16").status).toBe("PAID");
    expect(paymentPosition("10", [], null, "2030-01-01").overdue).toBe(false);
  });
});

describe("overdueWeek (ADR-167)", () => {
  it("counts weeks from the day after the due date", () => {
    expect(overdueWeek("2026-12-15", "2026-12-16")).toBe(0);
    expect(overdueWeek("2026-12-15", "2026-12-22")).toBe(0);
    expect(overdueWeek("2026-12-15", "2026-12-23")).toBe(1);
    expect(overdueWeek("2026-12-15", "2027-01-13")).toBe(4);
  });
});

describe("credit notes (ADR-168)", () => {
  it("lowers the balance; a statement cleared by credit alone is CREDITED", () => {
    const pay = (amount: string) => ({ amount, voided: false });
    expect(paymentPosition("115", [pay("50")], "2026-12-15", "2026-12-16", "15")).toEqual({
      paid: "50.00",
      credited: "15.00",
      balance: "50.00",
      status: "PART_PAID",
      overdue: true,
    });
    expect(paymentPosition("115", [], null, "2026-12-16", "115")).toMatchObject({
      status: "CREDITED",
      balance: "0.00",
      overdue: false,
    });
    expect(paymentPosition("115", [pay("15")], null, "2026-12-16", "100").status).toBe("PAID");
    expect(paymentPosition("115", [], null, "2026-12-16", "15").status).toBe("UNPAID");
  });
  it("takes the tax part out of a credit at the statement's percent", () => {
    expect(taxInCredit("115", "15.0000")).toBe("15.00");
    expect(taxInCredit("10", "15")).toBe("1.30");
    expect(taxInCredit("10", null)).toBe("0.00");
  });
});

describe("invoices (ADR-169)", () => {
  it("numbers each year's series in order", () => {
    expect(nextNumber("INV", 2026, null, 5)).toBe("INV-2026-00001");
    expect(nextNumber("INV", 2026, "INV-2026-00041", 5)).toBe("INV-2026-00042");
    expect(nextNumber("CN", 2027, null, 4)).toBe("CN-2027-0001");
  });
  it("is a tax invoice only with the seller's VAT number and tax on the statement", () => {
    const seller = { name: "P", lines: [], vatNumber: "300000000000003", crNumber: null };
    expect(invoiceTitle(seller, "VAT 15%")).toBe("TAX_INVOICE");
    expect(invoiceTitle(seller, null)).toBe("INVOICE");
    expect(invoiceTitle({ ...seller, vatNumber: null }, "VAT 15%")).toBe("INVOICE");
  });
  it("needs the seller's legal name; empty numbers are none", () => {
    expect(profileSchema.parse({ legalName: " Co ", vatNumber: "" })).toEqual({
      legalName: "Co",
      address: "",
      vatNumber: null,
      crNumber: null,
    });
    expect(profileSchema.safeParse({ legalName: "" }).success).toBe(false);
  });
});
