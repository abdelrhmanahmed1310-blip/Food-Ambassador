import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  actionsWithinLimits,
  AUTONOMY_FOR,
  creditRequest,
  readSettings,
  targetPrice,
} from "./rules";

/** Pure rules of the invoice matching and menu & margin agents (ADR-142). */

const d = (v: string) => new Decimal(v);
const line = (over: Partial<Parameters<typeof creditRequest>[0][number]>) => ({
  lineNo: 1,
  sku: "FLOUR",
  match: "PRICE_VARIANCE",
  quantity: d("50"),
  quantityBase: d("50"),
  unitPrice: d("12"),
  orderedUnitPrice: d("10"),
  quantityVariance: d("0"),
  priceVariance: d("100"),
  ...over,
});

describe("creditRequest", () => {
  it("asks for price above the order and quantity beyond the receipt, in the line's unit", () => {
    const r = creditRequest([
      line({}),
      // 2 bags of 25 kg billed, 10 kg more than received: 0.4 bag at 300.
      line({
        lineNo: 2,
        sku: "SUGAR",
        match: "QUANTITY_VARIANCE",
        quantity: d("2"),
        quantityBase: d("50"),
        unitPrice: d("300"),
        quantityVariance: d("10"),
        priceVariance: d("0"),
      }),
    ]);
    expect(r.lines.map((l) => [l.lineNo, l.reason, l.amount.toFixed(2)])).toEqual([
      [1, "PRICE", "100.00"],
      [2, "QUANTITY", "120.00"],
    ]);
    expect(r.total.toFixed(2)).toBe("220.00");
  });

  it("never nets off a line billed below the order price", () => {
    const r = creditRequest([line({ priceVariance: d("-30") }), line({ lineNo: 2 })]);
    expect(r.total.toFixed(2)).toBe("100.00");
    expect(creditRequest([line({ priceVariance: d("-30") })]).total.isZero()).toBe(true);
  });
});

describe("targetPrice", () => {
  it("keeps a net price as it is and grosses up a price that includes VAT", () => {
    expect(
      targetPrice({
        suggestedNet: d("33.34"),
        entered: d("25"),
        net: d("25"),
        includesTax: false,
      }).toFixed(2),
    ).toBe("33.34");
    // 28.75 entered = 25 net at 15 %: 33.34 net becomes 38.35 entered (rounded up).
    expect(
      targetPrice({
        suggestedNet: d("33.34"),
        entered: d("28.75"),
        net: d("25"),
        includesTax: true,
      }).toFixed(2),
    ).toBe("38.35");
  });
});

describe("settings and autonomy", () => {
  it("falls back to defaults; drafts are replenishment's, and invoices act only from an amount", () => {
    expect(readSettings("INVOICE_MATCHING", { minCreditAmount: "abc" })).toEqual({
      investigateCritical: false,
      escalateAfterHours: 24,
      expireAfterDays: 0,
      escalateBackupUserId: "",
      minCreditAmount: "0",
      uninvoicedAfterDays: 14,
      maxCreditAmount: "0",
      photoDraftDays: 3,
      priceListTolerancePercent: 2,
      maxActionsPerRun: 3,
      holdHours: 24,
    });
    expect(readSettings("FOOD_SAFETY", {})).toEqual({
      investigateCritical: false,
      escalateAfterHours: 24,
      expireAfterDays: 0,
      escalateBackupUserId: "",
      branchIds: [],
      complianceBelowPercent: 80,
      expiringWithinDays: 2,
      readingsPerDay: 2,
      maxActionsPerRun: 3,
      holdHours: 4,
      branchOverrides: [],
    });
    expect(
      readSettings("MENU_MARGIN", { effectiveInDays: "3", investigateCritical: "on" }),
    ).toEqual({
      investigateCritical: true,
      escalateAfterHours: 24,
      expireAfterDays: 0,
      escalateBackupUserId: "",
      proposeRecipeChanges: true,
      effectiveInDays: 3,
      maxIncreasePercent: 5,
      maxActionsPerRun: 3,
      holdHours: 24,
    });
    expect(AUTONOMY_FOR.REPLENISHMENT).toEqual(["SUGGEST", "DRAFT", "ACT"]);
    expect(AUTONOMY_FOR.MENU_MARGIN).toEqual(["SUGGEST", "ACT"]);
    // Small supplier differences may be accepted by the agent once trusted (ADR-187).
    expect(AUTONOMY_FOR.INVOICE_MATCHING).toEqual(["SUGGEST", "ACT"]);
    expect(AUTONOMY_FOR.LABOUR_SALES).toEqual(["SUGGEST"]);
  });
});

describe("actionsWithinLimits (ADR-145)", () => {
  const po = (index: number, total: string, currency = "SAR") => ({
    index,
    kind: "PURCHASE_ORDER",
    detail: { total, currency },
  });
  it("keeps orders within the per-order and the 24-hour amounts, in the organization's currency", () => {
    const settings = readSettings("REPLENISHMENT", {
      maxOrderAmount: "1000",
      maxDailyAmount: "1500",
    });
    const ctx = { baseCurrency: "SAR", actedToday: d("200") };
    expect(
      actionsWithinLimits(
        "REPLENISHMENT",
        settings,
        [po(0, "900"), po(1, "1200"), po(2, "500"), po(3, "300"), po(4, "100", "USD")],
        ctx,
      ),
    ).toEqual([0, 3]);
    expect(
      actionsWithinLimits("REPLENISHMENT", readSettings("REPLENISHMENT", {}), [po(0, "1")], ctx),
    ).toEqual([]);
  });
  it("uses a supplier's own per-order amount in place of the general one (ADR-171)", () => {
    const A = "00000000-0000-7000-8000-00000000000a";
    const B = "00000000-0000-7000-8000-00000000000b";
    const C = "00000000-0000-7000-8000-00000000000c";
    const settings = readSettings("REPLENISHMENT", {
      maxOrderAmount: "1000",
      maxDailyAmount: "100000",
      supplierLimits: [
        { supplierId: A, maxOrderAmount: "3000" },
        { supplierId: B, maxOrderAmount: "0" },
      ],
    });
    const order = (index: number, total: string, supplierId?: string) => ({
      index,
      kind: "PURCHASE_ORDER",
      detail: { total, currency: "SAR", ...(supplierId ? { supplierId } : {}) },
    });
    expect(
      actionsWithinLimits(
        "REPLENISHMENT",
        settings,
        [
          order(0, "2500", A),
          order(1, "10", B),
          order(2, "2500", C),
          order(3, "900", C),
          order(4, "900"),
        ],
        { baseCurrency: "SAR", actedToday: d("0") },
      ),
    ).toEqual([0, 3, 4]);
    // A warehouse's cap applies on top (ADR-174): within both, or it waits.
    const W1 = "00000000-0000-7000-8000-0000000000f1";
    const capped = readSettings("REPLENISHMENT", {
      maxOrderAmount: "1000",
      maxDailyAmount: "100000",
      supplierLimits: [{ supplierId: A, maxOrderAmount: "3000" }],
      warehouseLimits: [{ warehouseId: W1, maxOrderAmount: "2000" }],
    });
    expect(
      actionsWithinLimits(
        "REPLENISHMENT",
        capped,
        [
          { ...order(0, "2500", A), warehouseId: W1 },
          { ...order(1, "1500", A), warehouseId: W1 },
          { ...order(2, "2500", A), warehouseId: null },
          { ...order(3, "900"), warehouseId: W1 },
        ],
        { baseCurrency: "SAR", actedToday: d("0") },
      ),
    ).toEqual([1, 2, 3]);
    // The same supplier twice is not a valid setting.
    expect(
      readSettings("REPLENISHMENT", {
        supplierLimits: [
          { supplierId: A, maxOrderAmount: "1" },
          { supplierId: A, maxOrderAmount: "2" },
        ],
      }).supplierLimits,
    ).toEqual([]);
  });

  it("caps non-conformances and price rises per run", () => {
    const nc = (index: number) => ({ index, kind: "RAISE_NC", detail: {} });
    expect(
      actionsWithinLimits(
        "FOOD_SAFETY",
        readSettings("FOOD_SAFETY", { maxActionsPerRun: "2" }),
        [nc(0), nc(1), nc(2)],
        { baseCurrency: "SAR", actedToday: d("0") },
      ),
    ).toEqual([0, 1]);
    const price = (index: number, from: string, to: string) => ({
      index,
      kind: "PRICE_CHANGE",
      detail: { price: from, newPrice: to },
    });
    expect(
      actionsWithinLimits(
        "MENU_MARGIN",
        readSettings("MENU_MARGIN", { maxIncreasePercent: "5", maxActionsPerRun: "2" }),
        [
          // A recipe change is never carried out by the agent (ADR-165).
          { index: 0, kind: "RECIPE_CHANGE", detail: { price: "10", newPrice: "10.1" } },
          price(1, "25", "26"),
          price(2, "25", "33.34"),
          price(3, "20", "21"),
          price(4, "10", "10.1"),
        ],
        { baseCurrency: "SAR", actedToday: d("0") },
      ),
    ).toEqual([1, 3]);
    expect(
      actionsWithinLimits("LABOUR_SALES", {}, [nc(0)], {
        baseCurrency: "SAR",
        actedToday: d("0"),
      }),
    ).toEqual([]);
  });
});

describe("acting within limits: waste & expiry and supplier prices (ADR-186)", () => {
  const ctx = { baseCurrency: "SAR", actedToday: d("0") };
  it("carries out transfers worth up to the value, in the organization's currency, never at 0", () => {
    const t = (index: number, value: string, currency = "SAR") => ({
      index,
      kind: "TRANSFER",
      detail: { value, currency },
    });
    const cands = [t(0, "50"), t(1, "150"), t(2, "100"), t(3, "10", "USD"), t(4, "20")];
    expect(
      actionsWithinLimits(
        "WASTE_EXPIRY",
        readSettings("WASTE_EXPIRY", { maxTransferValue: "100", maxActionsPerRun: "2" }),
        cands,
        ctx,
      ),
    ).toEqual([0, 2]);
    expect(
      actionsWithinLimits("WASTE_EXPIRY", readSettings("WASTE_EXPIRY", {}), cands, ctx),
    ).toEqual([]);
  });
  it("makes new labels alone only up to the number per run, never by default (ADR-209)", () => {
    const r = (index: number) => ({ index, kind: "RELABEL", detail: {} });
    const cands = [r(0), r(1), r(2)];
    expect(
      actionsWithinLimits(
        "ALLERGEN_LABELS",
        readSettings("ALLERGEN_LABELS", { maxActionsPerRun: "2" }),
        cands,
        ctx,
      ),
    ).toEqual([0, 1]);
    expect(
      actionsWithinLimits("ALLERGEN_LABELS", readSettings("ALLERGEN_LABELS", {}), cands, ctx),
    ).toEqual([]);
  });
  it("holds tills only past the set hours, never by default (ADR-201)", () => {
    const h = (index: number, hoursOpen: number | null) => ({
      index,
      kind: "HOLD_TILL",
      detail: { hoursOpen },
    });
    const cands = [h(0, 50), h(1, 10), h(2, 24), h(3, null), h(4, 72)];
    expect(
      actionsWithinLimits(
        "DAILY_CLOSE",
        readSettings("DAILY_CLOSE", { holdAfterHours: "24", maxActionsPerRun: "2" }),
        cands,
        ctx,
      ),
    ).toEqual([0, 2]);
    expect(actionsWithinLimits("DAILY_CLOSE", readSettings("DAILY_CLOSE", {}), cands, ctx)).toEqual(
      [],
    );
  });
  it("accepts invoices only up to the credit amount, in the organization's currency (ADR-187)", () => {
    const c = (index: number, total: string, currency = "SAR") => ({
      index,
      kind: "CREDIT_REQUEST",
      detail: { total, currency },
    });
    const cands = [c(0, "40"), c(1, "250"), c(2, "200"), c(3, "5", "USD"), c(4, "12.50")];
    expect(
      actionsWithinLimits(
        "INVOICE_MATCHING",
        readSettings("INVOICE_MATCHING", { maxCreditAmount: "200", maxActionsPerRun: "2" }),
        cands,
        ctx,
      ),
    ).toEqual([0, 2]);
    expect(
      actionsWithinLimits("INVOICE_MATCHING", readSettings("INVOICE_MATCHING", {}), cands, ctx),
    ).toEqual([]);
  });
  it("switches suppliers only from the acting saving, one a run by default", () => {
    const sw = (index: number, saving: string) => ({
      index,
      kind: "SUPPLIER_SWITCH",
      detail: { saving },
    });
    expect(
      actionsWithinLimits(
        "SUPPLIER_PRICES",
        readSettings("SUPPLIER_PRICES", {}),
        [sw(0, "6.0"), sw(1, "12.5"), sw(2, "20.0")],
        ctx,
      ),
    ).toEqual([1]);
    expect(
      actionsWithinLimits(
        "SUPPLIER_PRICES",
        readSettings("SUPPLIER_PRICES", { maxActionsPerRun: "0" }),
        [sw(0, "50.0")],
        ctx,
      ),
    ).toEqual([]);
  });
});
