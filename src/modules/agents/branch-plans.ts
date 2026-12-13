import type { AgentKindCode, Finding } from "./rules";

/**
 * Per-branch agent settings (DECISIONS.md ADR-190): an agent that works
 * branch by branch (daily close, food safety, labour vs sales) can be off
 * for some branches or use its own thresholds there. A run is split into
 * plans — the organization's settings for every other branch, and one plan
 * per branch with its own — and the results are put back together as one
 * run. Pure rules here.
 */

export const BRANCH_AGENTS = ["DAILY_CLOSE", "FOOD_SAFETY", "LABOUR_SALES"] as const;
export type BranchAgent = (typeof BRANCH_AGENTS)[number];
export const isBranchAgent = (k: AgentKindCode): k is BranchAgent =>
  (BRANCH_AGENTS as readonly string[]).includes(k);

/** The thresholds a branch may set for itself, per agent. */
export const OVERRIDE_FIELDS = {
  DAILY_CLOSE: ["cashTolerance", "voidAlertPercent", "salesDropPercent"],
  FOOD_SAFETY: ["complianceBelowPercent", "expiringWithinDays"],
  LABOUR_SALES: ["labourTargetPercent", "minSalesPerLabourHour", "maxSalesPerLabourHour"],
} as const satisfies Record<BranchAgent, readonly string[]>;

type Override = { branchId: string; off: boolean } & Record<string, unknown>;
type WithBranches = { branchIds: string[]; branchOverrides: Override[] };

/** Settings as a runner takes them: the branches to look at, and those to leave out. */
export type Plan<S> = Omit<S, "branchOverrides"> & { branchOverrides: []; skipBranchIds: string[] };

export function branchPlans<S extends WithBranches>(settings: S): Array<Plan<S>> {
  const overrides = settings.branchOverrides;
  const inScope = (id: string) =>
    settings.branchIds.length === 0 || settings.branchIds.includes(id);
  const plans: Array<Plan<S>> = [
    { ...settings, branchOverrides: [], skipBranchIds: overrides.map((o) => o.branchId) },
  ];
  for (const o of overrides) {
    if (o.off || !inScope(o.branchId)) continue;
    const own = Object.fromEntries(
      Object.entries(o).filter(
        ([k, v]) =>
          k !== "branchId" &&
          k !== "off" &&
          k !== "runHour" &&
          v !== undefined &&
          v !== null &&
          v !== "",
      ),
    );
    plans.push({
      ...settings,
      ...own,
      branchIds: [o.branchId],
      branchOverrides: [],
      skipBranchIds: [],
    });
  }
  return plans;
}

type Result<P> = { summary: Record<string, unknown>; findings: Finding[]; proposals: P[] };
const RANK = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;

/** Plans' results as one run: counts added, lists joined, findings by severity. */
export function mergeResults<P, R extends Result<P>>(results: R[]): R {
  if (results.length === 1) return results[0];
  const summary: Record<string, unknown> = {};
  for (const r of results)
    for (const [k, v] of Object.entries(r.summary)) {
      const had = summary[k];
      if (typeof v === "number" && (had === undefined || typeof had === "number"))
        summary[k] = ((had as number | undefined) ?? 0) + v;
      else if (Array.isArray(v) && (had === undefined || Array.isArray(had)))
        summary[k] = [...((had as unknown[] | undefined) ?? []), ...v];
      else if (had === undefined) summary[k] = v;
    }
  const findings = results
    .flatMap((r) => r.findings)
    .map((f, i) => ({ f, i }))
    .sort((a, b) => RANK[a.f.severity] - RANK[b.f.severity] || a.i - b.i)
    .map((x) => x.f);
  return {
    ...results[0],
    summary,
    findings,
    proposals: results.flatMap((r) => r.proposals),
  };
}

/** Where-clause for the branches a plan looks at: chosen, within the person's access, not skipped. */
export function planBranchWhere(
  plan: { branchIds: string[]; skipBranchIds?: string[] },
  access: "all" | readonly string[],
) {
  return {
    AND: [
      ...(plan.branchIds.length ? [{ id: { in: plan.branchIds } }] : []),
      ...(access === "all" ? [] : [{ id: { in: [...access] } }]),
      ...(plan.skipBranchIds?.length ? [{ id: { notIn: plan.skipBranchIds } }] : []),
    ],
  };
}

/** Branches with their own run hour (ADR-208), switched on for the agent. */
export function branchRunHours(
  settings: WithBranches,
): Array<{ branchId: string; runHour: number }> {
  return settings.branchOverrides.flatMap((o) =>
    !o.off &&
    typeof o.runHour === "number" &&
    (settings.branchIds.length === 0 || settings.branchIds.includes(o.branchId))
      ? [{ branchId: o.branchId, runHour: o.runHour }]
      : [],
  );
}

/** What a scheduled run looks at (ADR-208): one branch at its own hour, or the rest. */
export type RunScope = { branchId: string } | { rest: true };

/**
 * Settings for a scoped run: one branch keeps its own thresholds; the
 * organization run leaves out the branches that run at their own hour.
 */
export function scopedSettings<S extends WithBranches>(settings: S, scope: RunScope): S {
  if ("branchId" in scope)
    return {
      ...settings,
      branchIds: [scope.branchId],
      branchOverrides: settings.branchOverrides.filter((o) => o.branchId === scope.branchId),
    };
  const own = new Set(branchRunHours(settings).map((b) => b.branchId));
  return {
    ...settings,
    branchOverrides: settings.branchOverrides.map((o) =>
      own.has(o.branchId) ? { ...o, off: true } : o,
    ),
  };
}
