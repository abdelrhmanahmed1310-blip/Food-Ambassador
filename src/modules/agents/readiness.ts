import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import { resolveTenantContext, type TenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { isReady, readinessChecks, type ReadinessFacts } from "./readiness-rules";
import { AGENT_KINDS, readSettings, type AgentKindCode } from "./rules";
import { canRunAgent } from "./service";

/**
 * Agent readiness (DECISIONS.md ADR-243): for every agent, what data,
 * settings and access it still needs, with where to fix each, so a
 * customer sees it before switching an agent on instead of after a run that
 * could not judge. Settings managers only: the counts are organization-wide.
 * Reads counts only; changes nothing.
 */
export async function agentReadiness(ctx: TenantContext) {
  assertPermission(ctx.grants, "org.settings.manage");
  const org = ctx.organizationId;
  const data = await withTenantTx(org, async (tx) => {
    const [agents, recipeSettings, assistant] = await Promise.all([
      tx.agent.findMany({
        where: { organizationId: org },
        select: { kind: true, enabled: true, runAsUserId: true, settings: true },
      }),
      tx.recipeSettings.findUnique({ where: { organizationId: org } }),
      tx.assistantSettings.findUnique({
        where: { organizationId: org },
        select: { enabled: true, testedAt: true },
      }),
    ]);
    const dishWhere = {
      organizationId: org,
      type: "DISH" as const,
      archivedAt: null,
      versions: { some: { status: "ACTIVE" as const } },
    };
    const pricedSource = {
      organizationId: org,
      archivedAt: null,
      lastUnitPrice: { not: null },
      supplier: { archivedAt: null, status: "APPROVED" as const },
      product: { archivedAt: null },
    };
    const [
      reorderRules,
      pricedSupplierItems,
      sourcesPerProduct,
      registers,
      purchaseOrders,
      checkpoints,
      lotsWithExpiry,
      activeRecipes,
      dishesWithTarget,
      publishedShifts,
      salaries,
      consentedCustomers,
      payouts,
      approvedLabels,
      products,
      employees,
      employeeDocuments,
      utilityExpenses,
      meterReadings,
      postedCounts,
    ] = await Promise.all([
      tx.reorderRule.count({ where: { organizationId: org } }),
      tx.supplierProduct.count({ where: pricedSource }),
      tx.supplierProduct.groupBy({ by: ["productId"], where: pricedSource, _count: true }),
      tx.posRegister.count({ where: { organizationId: org, archivedAt: null } }),
      tx.purchaseOrder.count({ where: { organizationId: org } }),
      tx.safetyCheckpoint.count({ where: { organizationId: org, archivedAt: null } }),
      tx.inventoryLot.count({ where: { organizationId: org, expiresOn: { not: null } } }),
      tx.recipe.count({ where: dishWhere }),
      tx.recipe.count({ where: { ...dishWhere, targetFoodCostFraction: { not: null } } }),
      tx.rosterShift.count({ where: { organizationId: org, publishedAt: { not: null } } }),
      tx.employeeSalary.count({ where: { organizationId: org } }),
      tx.posCustomer.count({ where: { organizationId: org, marketingConsent: true } }),
      tx.deliveryPayout.count({ where: { organizationId: org } }),
      tx.recipeLabel.count({ where: { organizationId: org, status: "APPROVED" } }),
      tx.product.count({ where: { organizationId: org, archivedAt: null } }),
      tx.employee.count({ where: { organizationId: org, status: { not: "TERMINATED" } } }),
      tx.employeeDocument.count({
        where: {
          organizationId: org,
          expiresOn: { not: null },
          employee: { status: { not: "TERMINATED" } },
        },
      }),
      tx.expense.count({
        where: { organizationId: org, status: "POSTED", category: { group: "UTILITIES" } },
      }),
      tx.utilityMeterReading.count({ where: { organizationId: org } }),
      tx.stockCount.count({ where: { organizationId: org, status: "POSTED" } }),
    ]);
    return {
      agents,
      assistantReady: Boolean(assistant?.enabled && assistant.testedAt),
      counts: {
        reorderRules,
        pricedSupplierItems,
        productsWithTwoSuppliers: sourcesPerProduct.filter((s) => s._count >= 2).length,
        registers,
        purchaseOrders,
        checkpoints,
        lotsWithExpiry,
        activeRecipes,
        // An organization-wide target covers every dish (food cost page).
        recipesWithTarget: recipeSettings?.targetFoodCostFraction
          ? activeRecipes
          : dishesWithTarget,
        publishedShifts,
        salaries,
        consentedCustomers,
        payouts,
        approvedLabels,
        products,
        employees,
        employeeDocuments,
        utilityExpenses,
        meterReadings,
        postedCounts,
      },
    };
  });

  const slug = ctx.organizationSlug;
  const runAsCache = new Map<string, TenantContext | null>();
  const runAs = async (userId: string) => {
    if (!runAsCache.has(userId))
      runAsCache.set(userId, await withSystemTx((tx) => resolveTenantContext(tx, userId, slug)));
    return runAsCache.get(userId) ?? null;
  };

  const out = [];
  for (const kind of AGENT_KINDS) {
    const a = data.agents.find((x) => x.kind === kind);
    const enabled = a?.enabled ?? false;
    let canRun = canRunAgent(kind, ctx);
    if (enabled) {
      const person = a?.runAsUserId ? await runAs(a.runAsUserId) : null;
      canRun = person !== null && canRunAgent(kind, person);
    }
    const facts: ReadinessFacts = {
      enabled,
      canRun,
      assistantReady: data.assistantReady,
      counts: data.counts,
      settings: settingsFacts(kind, a?.settings),
    };
    const checks = readinessChecks(kind, facts);
    out.push({ kind, enabled, ready: isReady(checks), checks });
  }
  return out;
}

function settingsFacts(kind: AgentKindCode, raw: unknown): ReadinessFacts["settings"] {
  const facts = { labourTargets: false, winBackMessage: false, agreedCommission: false };
  if (kind === "LABOUR_SALES") {
    const s = readSettings("LABOUR_SALES", raw ?? {});
    facts.labourTargets =
      s.labourTargetPercent !== null || Boolean(s.minSalesPerLabourHour && s.maxSalesPerLabourHour);
  }
  if (kind === "WIN_BACK")
    facts.winBackMessage = readSettings("WIN_BACK", raw ?? {}).message !== "";
  if (kind === "DELIVERY_PAYOUTS") {
    const s = readSettings("DELIVERY_PAYOUTS", raw ?? {});
    facts.agreedCommission = s.agreedCommissionPercent !== null || s.connectorRates.length > 0;
  }
  return facts;
}
