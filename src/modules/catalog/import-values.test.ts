import { describe, expect, it } from "vitest";
import { lotTrackingFrom, productTypeFrom, storageFrom } from "./import-values";

describe("product import values (ADR-242)", () => {
  it("reads codes in any case and everyday wording for the type", () => {
    expect(productTypeFrom("RAW_MATERIAL")).toBe("RAW_MATERIAL");
    expect(productTypeFrom(" raw material ")).toBe("RAW_MATERIAL");
    expect(productTypeFrom("Raw-Materials")).toBe("RAW_MATERIAL");
    expect(productTypeFrom("Semi finished")).toBe("SEMI_FINISHED");
    expect(productTypeFrom("Finished goods")).toBe("FINISHED_GOOD");
    expect(productTypeFrom("Packaging")).toBe("PACKAGING");
    expect(productTypeFrom("consumables")).toBe("CONSUMABLE");
    expect(productTypeFrom("مادة خام")).toBe("RAW_MATERIAL");
  });

  it("returns an unknown value as typed so the import can report it", () => {
    expect(productTypeFrom(" Palace ")).toBe("Palace");
    expect(lotTrackingFrom("sometimes")).toBe("sometimes");
    expect(storageFrom("warm")).toBe("warm");
  });

  it("reads yes/no and lot-and-expiry wording for lot tracking", () => {
    expect(lotTrackingFrom("")).toBe("NONE");
    expect(lotTrackingFrom("No")).toBe("NONE");
    expect(lotTrackingFrom("yes")).toBe("LOT");
    expect(lotTrackingFrom("lot")).toBe("LOT");
    expect(lotTrackingFrom("Lot & expiry")).toBe("LOT_AND_EXPIRY");
    expect(lotTrackingFrom("lot and expiry")).toBe("LOT_AND_EXPIRY");
    expect(lotTrackingFrom("LOT_AND_EXPIRY")).toBe("LOT_AND_EXPIRY");
  });

  it("reads storage wording", () => {
    expect(storageFrom("")).toBe("AMBIENT");
    expect(storageFrom("Dry")).toBe("AMBIENT");
    expect(storageFrom("fridge")).toBe("CHILLED");
    expect(storageFrom("Freezer")).toBe("FROZEN");
    expect(storageFrom("chilled")).toBe("CHILLED");
  });
});
