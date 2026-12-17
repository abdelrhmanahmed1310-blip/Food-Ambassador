import { describe, expect, it } from "vitest";
import { addUp, checkInvoice } from "./photo-accuracy-rules";

/** How documents read from photos held up (ADR-289). */

const header = {
  read: { invoiceNumber: "M-1", invoiceDate: "2026-12-10" },
  final: { invoiceNumber: "M-1", invoiceDate: "2026-12-10" },
};

describe("photo accuracy rules (ADR-289)", () => {
  it("tells kept, corrected, removed and hand-added lines apart", () => {
    const c = checkInvoice({
      filled: [
        { lineNo: 1, quantity: "10", unitPrice: "10" },
        { lineNo: 2, quantity: "5", unitPrice: "4" },
        { lineNo: 3, quantity: "1", unitPrice: "7" },
      ],
      notFilled: 1,
      posted: [
        { lineNo: 1, quantity: "10.000000", unitPrice: "10.0" },
        { lineNo: 2, quantity: "5", unitPrice: "4.5" },
        { lineNo: 4, quantity: "1", unitPrice: "7" },
      ],
      ...header,
    });
    expect(c).toEqual({
      kept: 1,
      corrected: 1,
      removed: 1,
      addedByHand: 1,
      notFilled: 1,
      headerCorrected: false,
    });
    expect(addUp([c])).toMatchObject({ invoices: 1, keptPercent: 33 });
    expect(addUp([])).toMatchObject({ invoices: 0, keptPercent: null });
  });

  it("notices a corrected invoice number or date, not one that was never read", () => {
    const base = { filled: [], notFilled: 0, posted: [] };
    expect(
      checkInvoice({
        ...base,
        ...header,
        final: { invoiceNumber: "M-1A", invoiceDate: "2026-12-10" },
      }).headerCorrected,
    ).toBe(true);
    expect(
      checkInvoice({
        ...base,
        read: { invoiceNumber: null, invoiceDate: null },
        final: { invoiceNumber: "M-9", invoiceDate: "2026-12-01" },
      }).headerCorrected,
    ).toBe(false);
  });
});
