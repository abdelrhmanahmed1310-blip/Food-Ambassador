import { Decimal, roundMoney } from "@/lib/decimal";

/**
 * The delivery payouts agent (DECISIONS.md ADR-205). Pure: from one imported
 * payout statement and our own delivery orders, what the platform still owes,
 * item by item. Counted from the records, never estimated:
 *
 * - MISSING: an order we accepted in the payout's period that it does not pay
 *   for, claimed at our order total;
 * - SHORT: an order paid at less than we recorded, claimed for the difference;
 * - COMMISSION: commission and fees above the agreed rate, when one is set,
 *   claimed for the excess on the statement's gross;
 * - BANK_SHORT: less arrived in the bank than the statement's net, when the
 *   amount received was entered.
 */

export type ClaimItem =
  | { reason: "MISSING"; order: string; amount: Decimal }
  | { reason: "SHORT"; order: string; recorded: Decimal; paid: Decimal; amount: Decimal }
  | { reason: "COMMISSION"; rate: Decimal; agreed: Decimal; amount: Decimal }
  | { reason: "BANK_SHORT"; net: Decimal; received: Decimal; amount: Decimal };

export interface PayoutForClaim {
  lines: ReadonlyArray<{
    match: string;
    order: string | null;
    gross: Decimal;
    recordedTotal: Decimal | null;
  }>;
  /** Accepted orders of the period that no payout has paid. */
  unpaid: ReadonlyArray<{ order: string; total: Decimal }>;
  gross: Decimal;
  commissionAndFees: Decimal;
  net: Decimal;
  received: Decimal | null;
}

export function payoutClaim(p: PayoutForClaim, agreedPercent: number | null) {
  const items: ClaimItem[] = [];
  for (const o of p.unpaid)
    if (o.total.gt(0))
      items.push({ reason: "MISSING", order: o.order, amount: roundMoney(o.total) });
  for (const l of p.lines) {
    if (l.match !== "AMOUNT_DIFFERS" || l.recordedTotal === null) continue;
    const diff = roundMoney(l.recordedTotal.minus(l.gross));
    if (diff.gt(0))
      items.push({
        reason: "SHORT",
        order: l.order ?? "",
        recorded: roundMoney(l.recordedTotal),
        paid: roundMoney(l.gross),
        amount: diff,
      });
  }
  if (agreedPercent !== null && p.gross.gt(0)) {
    const rate = p.commissionAndFees.dividedBy(p.gross).times(100);
    const agreed = new Decimal(agreedPercent);
    if (rate.gt(agreed)) {
      const amount = roundMoney(rate.minus(agreed).dividedBy(100).times(p.gross));
      if (amount.gt(0))
        items.push({ reason: "COMMISSION", rate: roundMoney(rate), agreed, amount });
    }
  }
  if (p.received !== null) {
    const short = roundMoney(p.net.minus(p.received));
    if (short.gt(0))
      items.push({
        reason: "BANK_SHORT",
        net: roundMoney(p.net),
        received: roundMoney(p.received),
        amount: short,
      });
  }
  const total = roundMoney(items.reduce((s, i) => s.plus(i.amount), new Decimal(0)));
  return { items, total };
}
