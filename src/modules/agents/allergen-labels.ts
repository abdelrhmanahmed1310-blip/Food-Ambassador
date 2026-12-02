import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { allergenMatrix, labelChecks } from "@/modules/nutrition/service";
import type { TenantContext } from "@/modules/tenancy/context";
import type { NewProposal } from "./replenishment";
import type { AllergenLabelsSettings, Finding } from "./rules";

/**
 * The allergen labels agent (DECISIONS.md ADR-206), for whoever works with
 * nutrition: approved recipe labels (ADR-040) that no longer match their
 * recipe — a new active version, or changed ingredients or allergen
 * declarations. A label whose data now shows an allergen it does not state
 * is critical. For each, it proposes making a new label; approving makes one
 * waiting for review by a second person, as by hand. Optionally it also
 * reports active dishes whose allergens are not established. It never
 * changes a declaration or approves a label.
 */

export function canRunAllergenLabels(ctx: TenantContext) {
  return hasPermission(ctx.grants, "nutrition.view") && hasPermission(ctx.grants, "recipes.view");
}

export async function runAllergenLabels(
  ctx: TenantContext,
  settings: AllergenLabelsSettings,
  count: () => void,
) {
  const checks = await labelChecks(ctx);
  count();
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  for (const c of checks) {
    findings.push({
      // A label that leaves out an allergen the data now shows is a safety matter.
      severity: c.added.length > 0 ? "CRITICAL" : "WARNING",
      code: "LABEL_OUT_OF_DATE",
      params: {
        recipe: c.code,
        label: c.labelNo,
        reason: c.versionChanged ? "VERSION" : "DATA",
        added: c.added.join(", ") || "-",
        removed: c.removed.join(", ") || "-",
        ready: c.readyForLabel ? "yes" : "no",
      },
      link: `recipes/${c.recipeId}/nutrition`,
    });
    if (c.pendingReview || !c.readyForLabel) continue;
    proposals.push({
      kind: "RELABEL",
      title: `${c.code} · ${c.name}`,
      detail: {
        recipeId: c.recipeId,
        recipe: c.code,
        name: c.name,
        labelNo: c.labelNo,
        versionChanged: c.versionChanged,
        added: c.added,
        removed: c.removed,
      },
      // Keyed to the out-of-date label, not the recipe (ADR-209): once a new label is
      // approved, a later change to the recipe gets a proposal of its own.
      entityType: "recipe_label",
      entityId: c.labelId,
    });
  }
  let unknown = 0;
  if (settings.reportUnknown) {
    const matrix = await allergenMatrix(ctx);
    count();
    const dishes = matrix.filter(
      (r) =>
        r.recipe.type === "DISH" && Object.values(r.allergens).some((a) => a.status === "UNKNOWN"),
    );
    unknown = dishes.length;
    if (dishes.length > 0)
      findings.push({
        severity: "INFO",
        code: "ALLERGENS_NOT_ESTABLISHED",
        params: {
          count: dishes.length,
          examples: dishes
            .slice(0, 5)
            .map((d) => d.recipe.code)
            .join(", "),
        },
        link: "recipes/allergens",
      });
  }
  const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 } as const;
  findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    summary: { outOfDate: checks.length, relabels: proposals.length, notEstablished: unknown },
    findings,
    proposals,
  };
}
