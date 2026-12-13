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

/** A finding with its place in the run, which investigations are keyed by (ADR-148). */
export type IndexedFinding<F> = F & { index: number };

/**
 * A run as one person sees it (ADR-214): with `branchIds` (their reach; null:
 * every branch), only findings, branch figures and proposals that belong to
 * no branch or to one of theirs. `partial` says something was left out.
 */
export function runForReach<F extends { branchId?: string }, P extends { branchId: string | null }>(
  run: { findings: readonly F[]; summary: Record<string, unknown>; proposals: readonly P[] },
  branchIds: readonly string[] | null,
): {
  findings: IndexedFinding<F>[];
  summary: Record<string, unknown>;
  proposals: P[];
  partial: boolean;
} {
  const mine = (b: string | null | undefined) => !b || branchIds === null || branchIds.includes(b);
  const findings = run.findings
    .map((f, index) => ({ ...f, index }))
    .filter((f) => mine(f.branchId));
  const proposals = run.proposals.filter((p) => mine(p.branchId));
  const allFigures = Array.isArray(run.summary.figures)
    ? (run.summary.figures as Array<{ branchId?: string }>)
    : null;
  const figures = allFigures?.filter((f) => mine(f.branchId)) ?? null;
  const partial =
    findings.length < run.findings.length ||
    proposals.length < run.proposals.length ||
    (allFigures !== null && figures!.length < allFigures.length);
  return {
    findings,
    summary: figures ? { ...run.summary, figures } : run.summary,
    proposals,
    partial,
  };
}
