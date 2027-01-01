import { featureForPath, isFeatureOn, moduleEntry } from "./registry";

/**
 * Module and function switches for a tenant context (ADR-137). The switches
 * shape what an organization uses; they never grant anything — permissions
 * are checked as before.
 */

/**
 * An organization's own switches, plus the modules its plan does not grant
 * (entitlements, ADR-327). A context already carries both in disabledFeatures.
 */
export type Switches = {
  disabledFeatures?: readonly string[] | null;
  billingPlan?: { excludedModules: readonly string[] } | null;
};
export const effectiveDisabled = (o: Switches): string[] => [
  ...(o.disabledFeatures ?? []),
  ...(o.billingPlan?.excludedModules ?? []).map(moduleEntry),
];
const disabledOf = (o: Switches) => new Set(effectiveDisabled(o));

/** Whether a function is on for this organization. */
export const featureOn = (ctx: Switches, key: string) => isFeatureOn(key, disabledOf(ctx));

/**
 * Whether a path is usable: a page under /o/{slug}/ whose function is off is
 * not. Paths outside the organization, and pages no function claims, are.
 */
export function pathEnabled(ctx: Switches, slug: string, path: string): boolean {
  const base = `/o/${slug}`;
  if (path !== base && !path.startsWith(`${base}/`)) return true;
  const key = featureForPath(path.slice(base.length));
  return key === null || featureOn(ctx, key);
}
