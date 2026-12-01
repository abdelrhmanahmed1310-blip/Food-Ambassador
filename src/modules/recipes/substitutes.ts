import "server-only";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import { loadUnits, toUnitDef } from "@/modules/catalog/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { CostPolicy, VersionCost } from "./costing";
import { costVersionsInTx, productUnitCostsInTx } from "./costs";
import { bestSubstitute, type SubstituteCandidate, type SubstituteLine } from "./substitute-rules";

/**
 * Cheaper substitutes for the ingredients of recipe versions (DECISIONS.md
 * ADR-165): products linked to the same library food, with the same allergen
 * statements, that cost less at the same quantity. Only the version's own
 * product lines are looked at, not those inside sub-recipes. Nothing changes;
 * a swap is made with bulk ingredient replacement on a new draft.
 */

export interface Substitution {
  from: { id: string; sku: string; name: string };
  to: { id: string; sku: string; name: string };
  /** The version's lines that use the product. */
  lines: number;
  /** Their cost now and with the substitute, per batch. */
  before: Decimal;
  after: Decimal;
  saving: Decimal;
}

export interface VersionSubstitutes {
  cost: VersionCost;
  /** The swap that saves the most, if any. */
  best: Substitution | null;
  /** Products with only cheaper candidates whose allergen statements differ. */
  allergensDiffer: number;
  /** The recipe has an open draft version, so a swap cannot be drafted now. */
  hasDraft: boolean;
}

export async function cheaperSubstitutes(
  ctx: TenantContext,
  versionIds: string[],
  policy: CostPolicy = "AVERAGE",
) {
  assertPermission(ctx.grants, "recipes.costs.view");
  const result = new Map<string, VersionSubstitutes>();
  if (versionIds.length === 0) return result;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const costs = await costVersionsInTx(tx, ctx, versionIds, { policy });
    const versions = await tx.recipeVersion.findMany({
      where: { organizationId: ctx.organizationId, id: { in: versionIds } },
      select: { id: true, recipeId: true },
    });
    const drafts = new Set(
      (
        await tx.recipeVersion.findMany({
          where: {
            organizationId: ctx.organizationId,
            recipeId: { in: versions.map((v) => v.recipeId) },
            status: "DRAFT",
          },
          select: { recipeId: true },
        })
      ).map((d) => d.recipeId),
    );
    const recipeOf = new Map(versions.map((v) => [v.id, v.recipeId]));
    const ingredients = await tx.recipeIngredient.findMany({
      where: {
        organizationId: ctx.organizationId,
        versionId: { in: versionIds },
        productId: { not: null },
      },
      select: { id: true, uomId: true },
    });
    const uomOf = new Map(ingredients.map((i) => [i.id, i.uomId]));
    const units = await loadUnits(tx, ctx, true);
    const unit = (id: string) => {
      const u = units.find((x) => x.id === id);
      return u ? toUnitDef(u) : null;
    };
    const usedIds = [
      ...new Set(
        [...costs.values()].flatMap((c) =>
          c.lines.flatMap((l) => (l.productId ? [l.productId] : [])),
        ),
      ),
    ];
    const used = await tx.product.findMany({
      where: {
        organizationId: ctx.organizationId,
        id: { in: usedIds },
        referenceFoodId: { not: null },
      },
      select: { id: true, sku: true, nameEn: true, referenceFoodId: true },
    });
    const foods = [...new Set(used.map((p) => p.referenceFoodId as string))];
    const pool = foods.length
      ? await tx.product.findMany({
          where: {
            organizationId: ctx.organizationId,
            archivedAt: null,
            referenceFoodId: { in: foods },
          },
          select: {
            id: true,
            sku: true,
            nameEn: true,
            referenceFoodId: true,
            baseUomId: true,
            conversions: { select: { uomId: true, factorToBase: true } },
          },
          orderBy: { sku: "asc" },
        })
      : [];
    const allIds = [...new Set([...used.map((p) => p.id), ...pool.map((p) => p.id)])];
    const unitCosts = await productUnitCostsInTx(tx, ctx, allIds, policy);
    const declarations = await tx.allergenDeclaration.findMany({
      where: { organizationId: ctx.organizationId, productId: { in: allIds }, supersededAt: null },
      select: { productId: true, allergen: true, status: true },
    });
    const allergens = new Map<string, Map<string, string>>(allIds.map((id) => [id, new Map()]));
    for (const d of declarations) allergens.get(d.productId)!.set(d.allergen, d.status);
    const names = new Map(
      [...used, ...pool].map((p) => [p.id, { id: p.id, sku: p.sku, name: p.nameEn }]),
    );

    for (const [versionId, cost] of costs) {
      let best: Substitution | null = null;
      let allergensDiffer = 0;
      for (const product of used) {
        const lines: SubstituteLine[] = [];
        let complete = true;
        for (const l of cost.lines.filter((x) => x.productId === product.id)) {
          const uom = unit(uomOf.get(l.ingredientId) ?? "");
          if (l.cost === null || l.missing || !uom) {
            complete = false;
            break;
          }
          lines.push({ gross: new Decimal(l.grossQuantity), uom, cost: new Decimal(l.cost) });
        }
        if (!complete || lines.length === 0) continue;
        const candidates: SubstituteCandidate[] = pool.flatMap((c) => {
          const base = unit(c.baseUomId);
          const unitCost = unitCosts.get(c.id);
          if (c.id === product.id || c.referenceFoodId !== product.referenceFoodId) return [];
          if (!base || !unitCost) return [];
          return [
            {
              id: c.id,
              base,
              conversions: c.conversions.map((x) => ({
                uomId: x.uomId,
                factorToBase: x.factorToBase.toString(),
              })),
              unitCost,
              allergens: allergens.get(c.id)!,
            },
          ];
        });
        const outcome = bestSubstitute(lines, allergens.get(product.id)!, candidates);
        if (outcome.kind === "ALLERGENS_DIFFER") allergensDiffer += 1;
        if (outcome.kind !== "FOUND") continue;
        if (best && !outcome.saving.gt(best.saving)) continue;
        best = {
          from: names.get(product.id)!,
          to: names.get(outcome.candidateId)!,
          lines: lines.length,
          before: outcome.before,
          after: outcome.after,
          saving: outcome.saving,
        };
      }
      result.set(versionId, {
        cost,
        best,
        allergensDiffer,
        hasDraft: drafts.has(recipeOf.get(versionId) ?? ""),
      });
    }
    return result;
  });
}
