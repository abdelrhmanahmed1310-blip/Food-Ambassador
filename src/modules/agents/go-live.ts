import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { goLiveSteps, nextStepsFollowUp, type GoLiveFacts } from "./go-live-rules";
import type { NewProposal } from "./replenishment";
import { readSettings, type Finding, type GoLiveSettings } from "./rules";

/**
 * The go-live readiness agent (DECISIONS.md ADR-283), for whoever sets up a
 * new organization: every day it checks the set-up steps — branches,
 * warehouses, products, suppliers and their prices, opening stock, recipes,
 * the menu, stock levels and, as chosen, employees, food-safety checkpoints
 * and business customers — reports what is missing with where to do it
 * (mostly an upload template with directions), and proposes one follow-up
 * with the next steps. Once every step is done it says so, and can be
 * switched off. It changes no record.
 */

export function canRunGoLive(ctx: TenantContext) {
  return hasPermission(ctx.grants, "org.settings.manage");
}

const BOUGHT = ["RAW_MATERIAL", "PACKAGING", "CONSUMABLE"] as const;

/** What there is now for each set-up step, counted in the organization. */
export async function goLiveFacts(ctx: TenantContext): Promise<GoLiveFacts> {
  const org = ctx.organizationId;
  return withTenantTx(org, async (tx) => {
    const active = { organizationId: org, archivedAt: null };
    const [
      branches,
      warehouses,
      products,
      boughtProducts,
      priced,
      suppliers,
      stocked,
      activeDishes,
      pricedMenuItems,
      reorderRules,
      employees,
      checkpoints,
      businessCustomers,
    ] = await Promise.all([
      tx.branch.count({ where: active }),
      tx.warehouse.count({ where: active }),
      tx.product.count({ where: active }),
      tx.product.count({ where: { ...active, type: { in: [...BOUGHT] } } }),
      tx.supplierProduct.findMany({
        where: {
          organizationId: org,
          archivedAt: null,
          lastUnitPrice: { not: null },
          supplier: { archivedAt: null, status: "APPROVED" },
          product: { archivedAt: null, type: { in: [...BOUGHT] } },
        },
        select: { productId: true },
        distinct: ["productId"],
      }),
      tx.supplier.count({ where: active }),
      tx.stockBalance.findMany({
        where: { organizationId: org, onHandQuantity: { gt: 0 } },
        select: { productId: true },
        distinct: ["productId"],
      }),
      tx.recipe.count({
        where: { ...active, type: "DISH", versions: { some: { status: "ACTIVE" } } },
      }),
      tx.menuItem.count({ where: { ...active, prices: { some: {} } } }),
      tx.reorderRule.count({ where: { organizationId: org } }),
      tx.employee.count({ where: { organizationId: org, status: { not: "TERMINATED" } } }),
      tx.safetyCheckpoint.count({ where: active }),
      tx.customer.count({ where: active }),
    ]);
    return {
      branches,
      warehouses,
      products,
      boughtProducts,
      pricedBoughtProducts: priced.length,
      suppliers,
      stockedProducts: stocked.length,
      activeDishes,
      pricedMenuItems,
      reorderRules,
      employees,
      checkpoints,
      businessCustomers,
    };
  });
}

export async function runGoLive(ctx: TenantContext, settings: GoLiveSettings, count: () => void) {
  if (!canRunGoLive(ctx)) throw forbidden();
  const org = ctx.organizationId;
  const facts = await goLiveFacts(ctx);
  count();

  const steps = goLiveSteps(facts, settings);
  const missing = steps.filter((s) => !s.done);
  const done = steps.length - missing.length;
  const findings: Finding[] = missing.map((s) => ({
    severity: "WARNING" as const,
    code: "GO_LIVE_STEP_MISSING",
    params: { step: s.step, count: s.count },
    link: s.link,
  }));
  findings.unshift({
    severity: "INFO",
    code: missing.length ? "GO_LIVE_PROGRESS" : "GO_LIVE_READY",
    params: { done, total: steps.length },
  });

  const proposals: NewProposal[] = [];
  if (missing.length) {
    const next = nextStepsFollowUp(missing, done, steps.length);
    proposals.push({
      kind: "FOLLOW_UP",
      title: next.title.en.slice(0, 200),
      detail: {
        agentKind: "GO_LIVE",
        steps: missing.slice(0, 3).map((s) => ({ step: s.step, link: s.link })),
        nextStep: { kind: "CHANGE", ...next },
      },
      // One open follow-up for the organization's set-up at a time.
      entityType: "go_live",
      entityId: org,
    });
  }

  return {
    summary: { done, total: steps.length, missing: missing.map((s) => s.step) },
    findings,
    proposals,
  };
}

/**
 * Set-up progress while the go-live agent is switched on (ADR-288), for
 * settings managers: counted now with the agent's own settings, for the
 * overview, the briefing, the weekly summary and outside agents. Null for
 * anyone else, or when the agent is off.
 */
export async function goLiveStatus(ctx: TenantContext) {
  if (!canRunGoLive(ctx)) return null;
  const agent = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agent.findFirst({
      where: { organizationId: ctx.organizationId, kind: "GO_LIVE", enabled: true },
      select: { settings: true, lastRunAt: true },
    }),
  );
  if (!agent) return null;
  const steps = goLiveSteps(await goLiveFacts(ctx), readSettings("GO_LIVE", agent.settings));
  const missing = steps.filter((s) => !s.done);
  return {
    done: steps.length - missing.length,
    total: steps.length,
    ready: missing.length === 0,
    lastRunAt: agent.lastRunAt,
    steps: steps.map((s) => ({ step: s.step, done: s.done, count: s.count, link: s.link })),
    next: missing.slice(0, 3).map((s) => ({ step: s.step, link: s.link })),
  };
}
export type GoLiveStatus = NonNullable<Awaited<ReturnType<typeof goLiveStatus>>>;
