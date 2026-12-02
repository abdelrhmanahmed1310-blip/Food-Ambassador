import type { Grant } from "@/modules/access/authorize";
import { ORGANIZATION_READ_PERMISSIONS } from "@/modules/access/permissions";

/**
 * Whose agent runs a person sees (DECISIONS.md ADR-212). Pure. A person whose
 * roles all hold at branch or warehouse level sees organization runs and the
 * own runs (ADR-208) of their branches only. Anyone holding a role across the
 * organization sees every run. Master-data reads, which every role holds
 * organization-wide (ADR-027), don't count.
 */
export type BranchReach =
  { all: true } | { all: false; branchIds: string[]; warehouseIds: string[] };

export function branchReachOf(grants: readonly Grant[]): BranchReach {
  const branchIds = new Set<string>();
  const warehouseIds = new Set<string>();
  for (const g of grants) {
    if (ORGANIZATION_READ_PERMISSIONS.has(g.permission)) continue;
    if (g.scope.type === "ORGANIZATION") return { all: true };
    if (g.scope.type === "BRANCH") branchIds.add(g.scope.branchId);
    else warehouseIds.add(g.scope.warehouseId);
  }
  return { all: false, branchIds: [...branchIds], warehouseIds: [...warehouseIds] };
}
