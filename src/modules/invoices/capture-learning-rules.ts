import { Decimal } from "@/lib/decimal";

/**
 * What a posted invoice teaches about a supplier's documents (DECISIONS.md
 * ADR-292). Pure: a line read from the photo that matched no product, and a
 * line the person added by hand, are the same goods when their quantities
 * are equal and no other pair shares that quantity. The supplier's code on
 * it, or its wording, is then remembered for that product.
 */

export interface UnmatchedRead {
  description: string;
  supplierCode: string | null;
  quantity: string | null;
}

export interface HandLine {
  productId: string;
  quantity: { toString(): string };
}

export function pairCorrections(
  read: readonly UnmatchedRead[],
  hand: readonly HandLine[],
): Array<{ read: UnmatchedRead; productId: string }> {
  const key = (q: { toString(): string } | null) => {
    if (q === null) return null;
    try {
      return new Decimal(q.toString()).toDecimalPlaces(6).toFixed();
    } catch {
      return null;
    }
  };
  const out: Array<{ read: UnmatchedRead; productId: string }> = [];
  for (const r of read) {
    const k = key(r.quantity);
    if (k === null) continue;
    const sameRead = read.filter((x) => key(x.quantity) === k);
    const sameHand = hand.filter((h) => key(h.quantity) === k);
    if (sameRead.length === 1 && sameHand.length === 1)
      out.push({ read: r, productId: sameHand[0]!.productId });
  }
  return out;
}

/** At most this many wordings are kept per supplier item, newest last. */
export const MAX_READ_NAMES = 10;

export function withReadName(
  names: readonly string[],
  name: string,
  same: (a: string, b: string) => boolean,
) {
  const clean = name.trim().slice(0, 200);
  if (!clean || names.some((n) => same(n, clean))) return null;
  return [...names, clean].slice(-MAX_READ_NAMES);
}
