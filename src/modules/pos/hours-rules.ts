/**
 * Selling hours of a menu category (ADR-164), pure so the server, the till,
 * the check screen and the ordering page decide alike. Hours are HH:MM in the
 * branch's time zone and may run past midnight (as menu board hours, ADR-133).
 */
import { inWindow } from "./board-rules";

export interface SellingHours {
  from: string;
  to: string;
}

/** The hours a category is limited to when sold, or null when it sells all day. */
export function sellingHours(c: {
  sellInHoursOnly: boolean;
  boardFrom: string | null;
  boardTo: string | null;
}): SellingHours | null {
  return c.sellInHoursOnly && c.boardFrom && c.boardTo
    ? { from: c.boardFrom, to: c.boardTo }
    : null;
}

/** Whether an item with these selling hours may be ordered at `time` (HH:MM, branch time). */
export function onSaleAt(hours: SellingHours | null | undefined, time: string): boolean {
  return !hours || inWindow(time, hours.from, hours.to);
}
