import { z } from "zod";
import { AGENT_KINDS } from "@/modules/agents/rules";
import {
  cleanEntries,
  dependencyProblems,
  isSwitchableModule,
  moduleEntry,
  MODULES,
} from "@/modules/features/registry";

/**
 * Plan entitlements (DECISIONS.md ADR-317): which modules and agents a plan
 * includes, and how many members and branches. Set by the platform operator;
 * no price or plan content is built into the app. A plan that restricts
 * nothing (the default) includes everything.
 */

/** Modules a plan may leave out: never the organization's own settings and general functions. */
const NEVER_LOCKED = new Set(["general", "settings"]);
export const PLAN_MODULES = MODULES.filter(
  (m) => isSwitchableModule(m) && !NEVER_LOCKED.has(m.key),
).map((m) => m.key);

const list = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .array(z.string())
    .default([])
    .transform((v) => [...new Set(v.filter(Boolean))])
    .pipe(z.array(z.enum(values, { error: "invalidOption" })));
const limit = z
  .union([z.string(), z.number()])
  .optional()
  .transform((v) => (v === undefined || v === "" ? null : Number(v)))
  .pipe(z.number({ error: "invalidNumber" }).int().min(1).max(1_000_000).nullable());

export const entitlementSchema = z.object({
  restrictModules: z.boolean().default(false),
  modules: list(PLAN_MODULES as unknown as [string, ...string[]]),
  restrictAgents: z.boolean().default(false),
  agents: list(AGENT_KINDS),
  maxMembers: limit,
  maxBranches: limit,
});
export type EntitlementInput = z.infer<typeof entitlementSchema>;

export interface PlanEntitlements {
  restrictModules: boolean;
  modules: string[];
  restrictAgents: boolean;
  agents: string[];
  maxMembers: number | null;
  maxBranches: number | null;
}

/**
 * The switch entries a plan locks: the modules it leaves out, and the
 * functions elsewhere that cannot work without them (e.g. the food cost
 * report without recipes).
 */
export function lockedEntries(
  plan: Pick<PlanEntitlements, "restrictModules" | "modules"> | null,
): string[] {
  if (!plan?.restrictModules) return [];
  const entries = new Set(PLAN_MODULES.filter((k) => !plan.modules.includes(k)).map(moduleEntry));
  for (let round = 0; round < 5; round++) {
    const problems = dependencyProblems(new Set(cleanEntries(entries)));
    if (problems.length === 0) break;
    for (const [needs] of problems) entries.add(needs);
  }
  return cleanEntries(entries);
}

/**
 * An organization's switches after a plan change: what the previous plan
 * locked comes back on, what the new one locks goes off; the organization's
 * own choices stay.
 */
export function applyLock(
  disabled: readonly string[],
  previouslyLocked: readonly string[],
  locked: readonly string[],
) {
  const own = disabled.filter((e) => !previouslyLocked.includes(e));
  return cleanEntries([...own, ...locked]);
}

export const agentIncluded = (
  plan: Pick<PlanEntitlements, "restrictAgents" | "agents"> | null,
  kind: string,
) => !plan?.restrictAgents || plan.agents.includes(kind);
