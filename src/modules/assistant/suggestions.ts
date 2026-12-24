import "server-only";
import { canSeeControlTower, controlTower } from "@/modules/controltower/service";
import type { Tile, TileKey } from "@/modules/controltower/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import type { Area } from "./context-rules";

/** Control Tower figures a question can be suggested from (ADR-306). */
export const PROMPTED_TILES: ReadonlySet<TileKey> = new Set([
  "CRITICAL_NCS",
  "PAST_TARGET",
  "OVERDUE_CAPA",
  "RECORDS_IN_SPEC",
  "CHECKLISTS_ON_TIME",
  "AUDIT_CRITICAL_FINDINGS",
  "OPEN_COMPLAINTS",
  "TRAINING_COMPLIANCE",
  "EXPIRING_STOCK",
]);

/**
 * Suggested questions for the page asked from: a few for its area, and up to
 * three from the person's own figures that need action or watching. Figures
 * come from the Control Tower (ADR-300) with the person's access; someone who
 * cannot see them gets none.
 */
export async function suggestedPrompts(ctx: TenantContext, area: Area) {
  let fromData: Tile[] = [];
  if (canSeeControlTower(ctx)) {
    const tower = await controlTower(ctx);
    fromData = tower.tiles
      .filter((t) => PROMPTED_TILES.has(t.key) && (t.band === "POOR" || t.band === "FAIR"))
      .slice(0, 3);
  }
  return { area, fromData };
}
