import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  matchReadLines,
  matchSupplier,
  nameSimilarity,
  parseCapture,
  readNumber,
  type OpenReceiptLine,
  type ReadLine,
} from "./capture-rules";

/** Supplier invoices read from a photo (ADR-273): checking the reply and matching lines. */

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    supplierName: "Mill Co",
    supplierTaxId: "300000000000003",
    invoiceNumber: " MC-1 ",
    invoiceDate: "2026-12-01",
    dueDate: null,
    currency: "sar",
    totalNet: "1,000.00",
    totalTax: "150",
    totalGross: "1150.00",
    lines: [],
    ...over,
  });

const line = (over: Partial<ReadLine> = {}): ReadLine => ({
  kind: "GOODS",
  description: "Flour",
  supplierCode: null,
  quantity: "10",
  unit: "kg",
  unitPrice: "5",
  netAmount: "50",
  taxRate: null,
  ...over,
});

const openLine = (over: Partial<OpenReceiptLine> = {}): OpenReceiptLine => ({
  id: "rl-1",
  productId: "flour",
  sku: "FLOUR",
  nameEn: "Flour",
  nameAr: "دقيق",
  supplierSku: null,
  uomCode: "kg",
  open: new Decimal("10"),
  ...over,
});

describe("reading the reply (ADR-273)", () => {
  it("cleans numbers, dates, text and the currency", () => {
    const r = parseCapture(reply())!;
    expect(r.header).toMatchObject({
      invoiceNumber: "MC-1",
      invoiceDate: "2026-12-01",
      currency: "SAR",
      totalNet: "1000",
      totalGross: "1150",
    });
  });

  it("reads Arabic-Indic digits and drops what is not a number or a date", () => {
    expect(readNumber("١٬٢٥٠٫٥")).toBe("1250.5");
    expect(readNumber("SAR 12.50")).toBe("12.5");
    expect(readNumber("n/a")).toBeNull();
    expect(readNumber("-5", { min: "0" })).toBeNull();
    const r = parseCapture(reply({ invoiceDate: "31/12/2026", currency: "riyal" }))!;
    expect(r.header.invoiceDate).toBeNull();
    expect(r.header.currency).toBeNull();
  });

  it("refuses a reply of another shape", () => {
    expect(parseCapture("not json")).toBeNull();
    expect(parseCapture(JSON.stringify({ lines: "x" }))).toBeNull();
  });
});

describe("recognising the supplier", () => {
  const suppliers = [
    { id: "a", name: "Mill Co", nameAr: "شركة المطاحن", taxId: "300-000-000-000-003" },
    { id: "b", name: "Fresh Farms Trading", nameAr: null, taxId: null },
  ];
  const header = parseCapture(reply())!.header;

  it("by tax number first, then by name", () => {
    expect(matchSupplier(header, suppliers)).toBe("a");
    expect(
      matchSupplier(
        { ...header, supplierTaxId: null, supplierName: "FRESH FARMS trading" },
        suppliers,
      ),
    ).toBe("b");
    expect(
      matchSupplier({ ...header, supplierTaxId: null, supplierName: "شركة المطاحن" }, suppliers),
    ).toBe("a");
  });

  it("not when nothing is close enough", () => {
    expect(
      matchSupplier({ ...header, supplierTaxId: null, supplierName: "Ocean Fish" }, suppliers),
    ).toBeNull();
  });
});

describe("matching lines to received goods", () => {
  it("by name, in either language", () => {
    expect(nameSimilarity("Flour 50kg bag", "flour")).toBeLessThan(0.6);
    const [m] = matchReadLines([line({ description: "دقيق" })], [openLine()]);
    expect(m).toMatchObject({ status: "MATCHED", productId: "flour", unitPrice: "5" });
  });

  it("by the supplier's item code or the SKU", () => {
    const [m] = matchReadLines(
      [line({ description: "WHT FLR T55", supplierCode: "fl-55" })],
      [openLine({ supplierSku: "FL-55" })],
    );
    expect(m.status).toBe("MATCHED");
  });

  it("spreads the quantity over receipts oldest first, the excess on the last", () => {
    const [m] = matchReadLines(
      [line({ quantity: "25" })],
      [openLine(), openLine({ id: "rl-2", open: new Decimal("10") })],
    );
    expect(m).toEqual({
      status: "MATCHED",
      productId: "flour",
      unitPrice: "5",
      allocations: [
        { receiptLineId: "rl-1", quantity: "10" },
        { receiptLineId: "rl-2", quantity: "15" },
      ],
    });
  });

  it("does not take the same received quantity twice", () => {
    const [a, b] = matchReadLines([line(), line()], [openLine()]);
    expect(a.status).toBe("MATCHED");
    expect(b).toEqual({ status: "NOT_MATCHED", reason: "NOT_RECEIVED" });
  });

  it("works out the price from the line amount when no unit price is printed", () => {
    const [m] = matchReadLines(
      [line({ unitPrice: null, netAmount: "45", quantity: "9" })],
      [openLine()],
    );
    expect(m).toMatchObject({ status: "MATCHED", unitPrice: "5" });
  });

  it("leaves lines it cannot be sure of to the person", () => {
    const open = [
      openLine(),
      openLine({ id: "rl-9", productId: "sugar", sku: "SUG", nameEn: "Sugar", nameAr: null }),
    ];
    const outcomes = matchReadLines(
      [
        line({ kind: "CHARGE", description: "Delivery" }),
        line({ description: "Olive oil" }),
        line({ unit: "box" }),
        line({ quantity: null }),
        line({ unitPrice: null, netAmount: null }),
      ],
      open,
    );
    expect(outcomes).toEqual([
      { status: "CHARGE" },
      { status: "NOT_MATCHED", reason: "NO_PRODUCT" },
      { status: "NOT_MATCHED", reason: "OTHER_UNIT" },
      { status: "NOT_MATCHED", reason: "NO_QUANTITY" },
      { status: "NOT_MATCHED", reason: "NO_PRICE" },
    ]);
  });

  it("treats common unit spellings as the same", () => {
    const [m] = matchReadLines([line({ unit: "KGS" })], [openLine()]);
    expect(m.status).toBe("MATCHED");
    const [n] = matchReadLines([line({ unit: "كجم" })], [openLine()]);
    expect(n.status).toBe("MATCHED");
  });
});
