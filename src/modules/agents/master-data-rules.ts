/**
 * The master data quality agent's pure rules (DECISIONS.md ADR-246).
 *
 * Likely duplicates: active products whose English names are the same once
 * case, punctuation, extra spaces and a trailing plural "s" are ignored
 * ("Basmati Rice", "basmati rice.", "Basmati  rices"). Only exact matches on
 * that key: nothing fuzzier, so a group is worth a person's look. Arabic
 * names are compared the same way when the English ones differ.
 */

export function nameKey(name: string | null | undefined): string {
  if (!name) return "";
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "") // Arabic diacritics and tatweel
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .join(" ");
}

export interface ProductForDuplicates {
  id: string;
  sku: string;
  nameEn: string;
  nameAr: string | null;
}

/** Groups of two or more products sharing a name key, largest first, then by first SKU. */
export function duplicateGroups(products: readonly ProductForDuplicates[]) {
  const byKey = new Map<string, ProductForDuplicates[]>();
  const add = (key: string, p: ProductForDuplicates) => {
    if (!key) return;
    const list = byKey.get(key) ?? [];
    list.push(p);
    byKey.set(key, list);
  };
  for (const p of products) add(`en:${nameKey(p.nameEn)}`, p);
  const groups: ProductForDuplicates[][] = [];
  const seen = new Set<string>();
  for (const list of byKey.values())
    if (list.length > 1) {
      groups.push(list);
      for (const p of list) seen.add(p.id);
    }
  // Arabic names, for products not already grouped by their English one.
  const byAr = new Map<string, ProductForDuplicates[]>();
  for (const p of products) {
    if (seen.has(p.id)) continue;
    const key = nameKey(p.nameAr);
    if (!key) continue;
    const list = byAr.get(key) ?? [];
    list.push(p);
    byAr.set(key, list);
  }
  for (const list of byAr.values()) if (list.length > 1) groups.push(list);
  return groups
    .map((g) => [...g].sort((a, b) => a.sku.localeCompare(b.sku)))
    .sort((a, b) => b.length - a.length || a[0]!.sku.localeCompare(b[0]!.sku));
}

/** "A, B, C and 4 more" style examples for a finding: at most `max` SKUs. */
export function examples(skus: readonly string[], max = 5): string {
  return skus.slice(0, max).join(", ");
}

/** The catalog gaps a master data run counted (ADR-248), from its stored summary. */
export function dataGaps(summary: unknown) {
  const s = (summary ?? {}) as Record<string, unknown>;
  const n = (k: string) => (typeof s[k] === "number" ? (s[k] as number) : 0);
  const gaps = {
    noSupplierPrice: n("noSupplierPrice"),
    unitsNotConvertible: n("unitsNotConvertible"),
    noAllergens: n("noAllergens"),
    noCategory: n("noCategory"),
    duplicateGroups: n("duplicateGroups"),
  };
  return {
    ...gaps,
    total: Object.values(gaps).reduce((a, b) => a + b, 0),
  };
}
