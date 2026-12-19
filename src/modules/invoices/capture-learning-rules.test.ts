import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { matchReadLines } from "./capture-rules";
import { MAX_READ_NAMES, pairCorrections, withReadName } from "./capture-learning-rules";

/** Learning from corrected invoices read from a photo (ADR-292). */

const read = (
  description: string,
  quantity: string | null,
  supplierCode: string | null = null,
) => ({
  description,
  supplierCode,
  quantity,
});

describe("learning from corrections (ADR-292)", () => {
  it("pairs a line not matched with a line added by hand of the same quantity, only when unique", () => {
    expect(
      pairCorrections(
        [read("Red threads", "2"), read("Mystery", "5"), read("Other", "5")],
        [
          { productId: "saffron", quantity: "2.000000" },
          { productId: "salt", quantity: "5" },
        ],
      ),
    ).toEqual([{ read: read("Red threads", "2"), productId: "saffron" }]);
    expect(
      pairCorrections([read("No quantity", null)], [{ productId: "x", quantity: "1" }]),
    ).toEqual([]);
  });

  it("keeps a new wording once, and only the latest few", () => {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    expect(withReadName(["Red threads"], "red threads", same)).toBeNull();
    expect(withReadName([], "  Red threads ", same)).toEqual(["Red threads"]);
    const many = Array.from({ length: MAX_READ_NAMES }, (_, i) => `n${i}`);
    expect(withReadName(many, "new", same)).toHaveLength(MAX_READ_NAMES);
  });

  it("matches a wording learned before", () => {
    const open = [
      {
        id: "r1",
        productId: "saffron",
        sku: "SAFFRON",
        nameEn: "Saffron",
        nameAr: null,
        supplierSku: null,
        readNames: ["Premium red threads"],
        uomCode: "g",
        open: new Decimal(4),
      },
    ];
    const [o] = matchReadLines(
      [
        {
          kind: "GOODS",
          description: "PREMIUM  red threads",
          supplierCode: null,
          quantity: "2",
          unit: "g",
          unitPrice: "50",
          netAmount: null,
          taxRate: null,
        },
      ],
      open,
    );
    expect(o).toMatchObject({ status: "MATCHED" });
  });
});
