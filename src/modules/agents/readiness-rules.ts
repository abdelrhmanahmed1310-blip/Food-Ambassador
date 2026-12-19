import type { AgentKindCode } from "./rules";

/**
 * What each agent needs before it can judge anything (DECISIONS.md ADR-243).
 * Pure: the service counts the organization's records and reads the agent's
 * settings; these rules turn the counts into checks. A required check that
 * fails means the agent's runs would report that it cannot judge, or find
 * nothing for want of data; an optional one only limits what it can do.
 */

export const READINESS_KEYS = [
  "ACCESS",
  "REORDER_LEVELS",
  "SUPPLIER_PRICES",
  "REGISTERS",
  "PURCHASE_ORDERS",
  "CHECKPOINTS",
  "LOTS_WITH_EXPIRY",
  "ACTIVE_RECIPES",
  "FOOD_COST_TARGETS",
  "LABOUR_TARGETS",
  "PUBLISHED_ROSTERS",
  "SALARIES",
  "TWO_SUPPLIERS",
  "WIN_BACK_MESSAGE",
  "CONSENTED_CUSTOMERS",
  "PAYOUT_STATEMENTS",
  "AGREED_COMMISSION",
  "APPROVED_LABELS",
  "PRODUCTS",
  "EMPLOYEES",
  "DOCUMENTS_WITH_EXPIRY",
  "UTILITY_EXPENSES",
  "METER_READINGS",
  "POSTED_COUNTS",
  "ASSISTANT",
] as const;
export type ReadinessKey = (typeof READINESS_KEYS)[number];

export interface ReadinessFacts {
  /** Switched on: the run-as person is checked; off: the person looking, who would switch it on. */
  enabled: boolean;
  canRun: boolean;
  /** The organization's own Claude key, switched on and tested (explanations, investigations). */
  assistantReady: boolean;
  counts: {
    reorderRules: number;
    pricedSupplierItems: number;
    productsWithTwoSuppliers: number;
    registers: number;
    purchaseOrders: number;
    checkpoints: number;
    lotsWithExpiry: number;
    activeRecipes: number;
    recipesWithTarget: number;
    publishedShifts: number;
    salaries: number;
    consentedCustomers: number;
    payouts: number;
    approvedLabels: number;
    products: number;
    employees: number;
    employeeDocuments: number;
    utilityExpenses: number;
    meterReadings: number;
    postedCounts: number;
  };
  settings: {
    labourTargets: boolean;
    winBackMessage: boolean;
    agreedCommission: boolean;
  };
}

export interface ReadinessCheck {
  key: ReadinessKey;
  ok: boolean;
  /** Without it the agent cannot do its work; optional checks only limit it. */
  required: boolean;
  /** How many records were found, where a count says more than yes or no. */
  count?: number;
  /** Where to fix it, under /o/{org}/. */
  link: string;
}

const has = (key: ReadinessKey, count: number, link: string, required = true): ReadinessCheck => ({
  key,
  ok: count > 0,
  required,
  count,
  link,
});

const setting = (key: ReadinessKey, ok: boolean, required = true): ReadinessCheck => ({
  key,
  ok,
  required,
  link: "agents",
});

export function readinessChecks(kind: AgentKindCode, f: ReadinessFacts): ReadinessCheck[] {
  const c = f.counts;
  const own: ReadinessCheck[] = (() => {
    switch (kind) {
      case "REPLENISHMENT":
        return [
          has("REORDER_LEVELS", c.reorderRules, "purchasing/reorder"),
          has("SUPPLIER_PRICES", c.pricedSupplierItems, "suppliers"),
        ];
      case "DAILY_CLOSE":
        return [has("REGISTERS", c.registers, "pos")];
      case "INVOICE_MATCHING":
        return [has("PURCHASE_ORDERS", c.purchaseOrders, "purchasing/orders")];
      case "FOOD_SAFETY":
        return [
          has("CHECKPOINTS", c.checkpoints, "food-safety/checkpoints"),
          has("LOTS_WITH_EXPIRY", c.lotsWithExpiry, "inventory/stock", false),
        ];
      case "MENU_MARGIN":
        return [
          has("ACTIVE_RECIPES", c.activeRecipes, "recipes"),
          has("FOOD_COST_TARGETS", c.recipesWithTarget, "recipes/food-cost"),
        ];
      case "WASTE_EXPIRY":
        return [has("LOTS_WITH_EXPIRY", c.lotsWithExpiry, "inventory/stock")];
      case "LABOUR_SALES":
        return [
          setting("LABOUR_TARGETS", f.settings.labourTargets),
          has("PUBLISHED_ROSTERS", c.publishedShifts, "hr/rosters"),
          has("SALARIES", c.salaries, "hr/employees"),
        ];
      case "SUPPLIER_PRICES":
        return [has("TWO_SUPPLIERS", c.productsWithTwoSuppliers, "suppliers")];
      case "WIN_BACK":
        return [
          setting("WIN_BACK_MESSAGE", f.settings.winBackMessage),
          has("CONSENTED_CUSTOMERS", c.consentedCustomers, "pos/customers"),
        ];
      case "DELIVERY_PAYOUTS":
        return [
          has("PAYOUT_STATEMENTS", c.payouts, "pos/delivery/payouts"),
          setting("AGREED_COMMISSION", f.settings.agreedCommission, false),
        ];
      case "ALLERGEN_LABELS":
        return [has("APPROVED_LABELS", c.approvedLabels, "recipes")];
      case "MASTER_DATA":
        return [has("PRODUCTS", c.products, "catalog/products")];
      case "PEOPLE_COMPLIANCE":
        return [
          has("EMPLOYEES", c.employees, "hr/employees"),
          has("DOCUMENTS_WITH_EXPIRY", c.employeeDocuments, "hr/employees", false),
        ];
      case "UTILITIES":
        return [
          has("UTILITY_EXPENSES", c.utilityExpenses, "finance/expenses"),
          has("REGISTERS", c.registers, "pos"),
          has("METER_READINGS", c.meterReadings, "finance/meters", false),
        ];
      case "SOLD_OUT":
        return [
          has("REGISTERS", c.registers, "pos"),
          has("ACTIVE_RECIPES", c.activeRecipes, "recipes"),
        ];
      case "PREP_PLANNING":
        return [
          has("ACTIVE_RECIPES", c.activeRecipes, "recipes"),
          has("REORDER_LEVELS", c.reorderRules, "purchasing/reorder", false),
        ];
      case "SUPPLIER_DELIVERY":
        return [has("PURCHASE_ORDERS", c.purchaseOrders, "purchasing/orders")];
      case "GO_LIVE":
        // It is what tells a new organization what to set up.
        return [];
      case "USAGE_VARIANCE":
        return [
          has("PRODUCTS", c.products, "catalog/products"),
          has("POSTED_COUNTS", c.postedCounts, "inventory/counts"),
        ];
    }
  })();
  return [
    {
      key: "ACCESS",
      ok: f.canRun,
      required: true,
      link: f.enabled ? "agents" : "settings/members",
    },
    ...own,
    { key: "ASSISTANT", ok: f.assistantReady, required: false, link: "settings/assistant" },
  ];
}

/** Ready: every required check passes. */
export function isReady(checks: readonly ReadinessCheck[]): boolean {
  return checks.every((c) => c.ok || !c.required);
}
