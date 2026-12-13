import { LOT_TRACKING, PRODUCT_TYPES, STORAGE_ZONES } from "./schemas";

/**
 * Friendly spellings accepted in product CSV imports (ADR-242). A cell is
 * matched after trimming, upper-casing and turning spaces, hyphens, "+" and
 * "&" into underscores, so "Raw material", "raw-material" and RAW_MATERIAL
 * are the same. A value that matches nothing is returned as typed, so the
 * import reports it with the allowed codes.
 */
const PRODUCT_TYPE_WORDS: Record<string, (typeof PRODUCT_TYPES)[number]> = {
  RAW: "RAW_MATERIAL",
  RAW_MATERIALS: "RAW_MATERIAL",
  INGREDIENT: "RAW_MATERIAL",
  INGREDIENTS: "RAW_MATERIAL",
  مادة_خام: "RAW_MATERIAL",
  مواد_خام: "RAW_MATERIAL",
  SEMI: "SEMI_FINISHED",
  SEMIFINISHED: "SEMI_FINISHED",
  SEMI_FINISHED_GOOD: "SEMI_FINISHED",
  SEMI_FINISHED_GOODS: "SEMI_FINISHED",
  PREP: "SEMI_FINISHED",
  نصف_مصنع: "SEMI_FINISHED",
  نصف_مصنعة: "SEMI_FINISHED",
  FINISHED: "FINISHED_GOOD",
  FINISHED_GOODS: "FINISHED_GOOD",
  FINISHED_PRODUCT: "FINISHED_GOOD",
  FINISHED_PRODUCTS: "FINISHED_GOOD",
  منتج_نهائي: "FINISHED_GOOD",
  منتج_تام: "FINISHED_GOOD",
  PACKAGE: "PACKAGING",
  PACKAGES: "PACKAGING",
  تغليف: "PACKAGING",
  مواد_تغليف: "PACKAGING",
  CONSUMABLES: "CONSUMABLE",
  مستهلكات: "CONSUMABLE",
};

const LOT_TRACKING_WORDS: Record<string, (typeof LOT_TRACKING)[number]> = {
  NO: "NONE",
  N: "NONE",
  FALSE: "NONE",
  "0": "NONE",
  لا: "NONE",
  YES: "LOT",
  Y: "LOT",
  TRUE: "LOT",
  "1": "LOT",
  LOTS: "LOT",
  BATCH: "LOT",
  نعم: "LOT",
  LOT_EXPIRY: "LOT_AND_EXPIRY",
  LOT_AND_EXPIRY_DATE: "LOT_AND_EXPIRY",
  LOT_WITH_EXPIRY: "LOT_AND_EXPIRY",
  EXPIRY: "LOT_AND_EXPIRY",
};

const STORAGE_WORDS: Record<string, (typeof STORAGE_ZONES)[number]> = {
  DRY: "AMBIENT",
  ROOM: "AMBIENT",
  ROOM_TEMPERATURE: "AMBIENT",
  جاف: "AMBIENT",
  CHILL: "CHILLED",
  COLD: "CHILLED",
  FRIDGE: "CHILLED",
  REFRIGERATED: "CHILLED",
  مبرد: "CHILLED",
  FROZE: "FROZEN",
  FREEZER: "FROZEN",
  مجمد: "FROZEN",
};

function key(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s\-+&]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function pick<T extends string>(
  raw: string,
  codes: readonly T[],
  words: Record<string, T>,
): string {
  const k = key(raw);
  if ((codes as readonly string[]).includes(k)) return k;
  return words[k] ?? raw.trim();
}

/** The product type code for a CSV cell, or the cell as typed. */
export const productTypeFrom = (raw: string) => pick(raw, PRODUCT_TYPES, PRODUCT_TYPE_WORDS);

/** The lot tracking code for a CSV cell (empty = NONE), or the cell as typed. */
export const lotTrackingFrom = (raw: string) =>
  raw.trim() === "" ? "NONE" : pick(raw, LOT_TRACKING, LOT_TRACKING_WORDS);

/** The storage code for a CSV cell (empty = AMBIENT), or the cell as typed. */
export const storageFrom = (raw: string) =>
  raw.trim() === "" ? "AMBIENT" : pick(raw, STORAGE_ZONES, STORAGE_WORDS);
