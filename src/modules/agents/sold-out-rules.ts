import { Decimal } from "@/lib/decimal";

/**
 * Rules of the sold-out agent (DECISIONS.md ADR-290). Pure: the runner reads
 * what one unit of each menu item uses and the usable stock of the warehouses
 * a branch sells from; these rules say how many units can still be made and
 * whether to take the item off the till or put it back.
 */

/**
 * Whole units the stock can make: the fewest any product allows. The best
 * warehouse counts, since each till sells from its own.
 */
export function unitsLeft(
  use: ReadonlyMap<string, Decimal>,
  stockByWarehouse: ReadonlyArray<ReadonlyMap<string, Decimal>>,
): { units: number; short: string[] } {
  let best = { units: -1, short: [] as string[] };
  for (const stock of stockByWarehouse) {
    let units = Number.POSITIVE_INFINITY;
    const per = new Map<string, number>();
    for (const [productId, q] of use) {
      if (!q.gt(0)) continue;
      const n = Decimal.max(stock.get(productId) ?? new Decimal(0), 0)
        .dividedBy(q)
        .floor()
        .toNumber();
      per.set(productId, n);
      units = Math.min(units, n);
    }
    if (!Number.isFinite(units)) continue;
    if (units > best.units)
      best = { units, short: [...per].filter(([, n]) => n === units).map(([id]) => id) };
  }
  return best.units < 0 ? { units: 0, short: [...use.keys()] } : best;
}

export type AvailabilityMove = "SOLD_OUT" | "BACK" | null;

/** Off the till below `minUnits`; back once it can make `backUnits` again. */
export function availabilityMove(
  units: number,
  soldOut: boolean,
  limits: { minUnits: number; backUnits: number },
): AvailabilityMove {
  if (!soldOut && units < limits.minUnits) return "SOLD_OUT";
  if (soldOut && units >= Math.max(limits.backUnits, limits.minUnits)) return "BACK";
  return null;
}
