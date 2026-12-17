import "server-only";
import { accessibleScope, holdsAnyGrant } from "@/modules/access/authorize";
import { businessDate } from "@/modules/inventory/rules";
import { productionPlan } from "@/modules/production/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { prepLine, type PrepLine } from "./prep-planning-rules";
import type { NewProposal } from "./replenishment";
import type { Finding, PrepPlanningSettings } from "./rules";

/**
 * The prep planning agent (DECISIONS.md ADR-287). Every morning it reads the
 * production plan (ADR-121) of each kitchen its person may produce in — a
 * warehouse that made a batch in the last 90 days or keeps stock levels for a
 * preparation — and proposes one plan per kitchen: the batches of each
 * preparation that branch requests, the reorder maximum or, when chosen, the
 * forecast need. Approving it makes planned production orders for today;
 * nothing is consumed until a person completes them. Once trusted it may make
 * them itself, within its limits.
 */

export function canRunPrepPlanning(ctx: TenantContext) {
  return holdsAnyGrant(ctx.grants, "production.manage");
}

const KITCHEN_LOOKBACK_DAYS = 90;

export async function runPrepPlanning(
  ctx: TenantContext,
  settings: PrepPlanningSettings,
  count: () => void,
  now = new Date(),
) {
  if (!canRunPrepPlanning(ctx)) throw forbidden();
  const org = ctx.organizationId;
  const scope = accessibleScope(ctx.grants, "production.manage");
  const since = new Date(now.getTime() - KITCHEN_LOOKBACK_DAYS * 86_400_000);
  const kitchens = await withTenantTx(org, (tx) =>
    tx.warehouse.findMany({
      where: {
        organizationId: org,
        archivedAt: null,
        ...(scope.all
          ? {}
          : { OR: [{ branchId: { in: scope.branchIds } }, { id: { in: scope.warehouseIds } }] }),
        AND: [
          {
            OR: [
              { productionOrders: { some: { createdAt: { gte: since } } } },
              { reorderRules: { some: { product: { producedBy: { some: {} } } } } },
            ],
          },
        ],
      },
      select: { id: true, code: true, branch: { select: { timeZone: true } } },
      orderBy: { code: "asc" },
    }),
  );
  count();

  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  let batches = 0;
  for (const k of kitchens) {
    const plan = await productionPlan(ctx, k.id, {
      coverDays: String(settings.coverDays),
      basis: "KITCHEN",
    });
    count();
    const lines: PrepLine[] = plan.rows
      .map((r) => prepLine(r, settings.useForecast))
      .filter((l): l is PrepLine => l !== null);
    const shortHistory = plan.rows.filter((r) => r.forecast.status === "SHORT_HISTORY").length;
    if (settings.useForecast && shortHistory)
      findings.push({
        severity: "INFO",
        code: "PREP_SHORT_HISTORY",
        params: { warehouse: k.code, count: shortHistory },
        link: `production/plan?warehouseId=${k.id}`,
      });
    if (!lines.length) continue;
    const plannedFor = businessDate(k.branch.timeZone ?? ctx.timeZone, now);
    batches += lines.reduce((a, l) => a + Number(l.batches), 0);
    findings.push({
      severity: "INFO",
      code: "PREP_PLANNED",
      params: {
        warehouse: k.code,
        count: lines.length,
        recipes: lines
          .slice(0, 5)
          .map((l) => `${l.recipe} ×${l.batches}`)
          .join(", "),
      },
      link: `production/plan?warehouseId=${k.id}`,
    });
    proposals.push({
      kind: "PRODUCE",
      title: `${k.code} · ${plannedFor} · ${lines.length} preparation(s)`.slice(0, 200),
      detail: {
        agentKind: "PREP_PLANNING",
        warehouse: k.code,
        plannedFor,
        coverDays: settings.coverDays,
        lines,
      },
      warehouseId: k.id,
      // One open plan per kitchen: a changed plan replaces the one not yet decided.
      entityType: "warehouse_prep",
      entityId: k.id,
    });
  }

  return {
    summary: { kitchens: kitchens.length, plans: proposals.length, batches },
    findings,
    proposals,
  };
}
