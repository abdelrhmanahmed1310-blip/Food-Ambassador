import { z } from "zod";
import type { Permission } from "@/modules/access/permissions";
import type { AgentKindCode } from "./rules";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * Agent roles (DECISIONS.md ADR-324): the 18 department managers of the
 * virtual management team. A role is configuration over existing parts:
 *
 * - the task agents it oversees (each agent belongs to exactly one role);
 * - the areas of the app it works with, each behind the permission a person
 *   needs to open it (a role sees only what the person asking may see);
 * - its approval rules, which are the agents' own and the platform's
 *   guardrails, never wider;
 * - its notes (memory), written by people.
 *
 * Roles with no task agent yet work with analysis and drafting only.
 */

export type RoleArea = { key: string; path: string; permission: Permission };

export const ROLE_KEYS = [
  "FOOD_COST",
  "PROCUREMENT",
  "CULINARY_MENU",
  "OPERATIONS",
  "MARKETING",
  "PRODUCT_DEVELOPMENT",
  "BUSINESS_DEVELOPMENT",
  "FOOD_SAFETY",
  "QUALITY",
  "REGULATORY",
  "SUPPLY_CHAIN",
  "PRODUCTION",
  "FINANCE",
  "PEOPLE",
  "CUSTOMER_EXPERIENCE",
  "SUSTAINABILITY",
  "MAINTENANCE",
  "DATA_SYSTEMS",
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLES: Record<RoleKey, { agents: AgentKindCode[]; areas: RoleArea[] }> = {
  FOOD_COST: {
    agents: ["MENU_MARGIN", "USAGE_VARIANCE"],
    areas: [
      { key: "foodCost", path: "reports/food-cost", permission: "recipes.costs.view" },
      { key: "usage", path: "reports/usage", permission: "inventory.view" },
      { key: "recipes", path: "recipes", permission: "recipes.view" },
      { key: "priceVariance", path: "reports/price-variance", permission: "purchasing.view" },
    ],
  },
  PROCUREMENT: {
    agents: ["SUPPLIER_PRICES", "INVOICE_MATCHING", "SUPPLIER_DELIVERY"],
    areas: [
      { key: "orders", path: "purchasing/orders", permission: "purchasing.view" },
      { key: "rfqs", path: "purchasing/rfqs", permission: "purchasing.view" },
      { key: "invoices", path: "purchasing/invoices", permission: "invoices.view" },
      { key: "suppliers", path: "suppliers", permission: "suppliers.view" },
      { key: "spend", path: "reports/spend", permission: "purchasing.view" },
    ],
  },
  CULINARY_MENU: {
    agents: ["SOLD_OUT"],
    areas: [
      { key: "menu", path: "menu", permission: "menu.view" },
      {
        key: "menuEngineering",
        path: "reports/menu-engineering",
        permission: "recipes.costs.view",
      },
      { key: "recipes", path: "recipes", permission: "recipes.view" },
    ],
  },
  OPERATIONS: {
    agents: ["DAILY_CLOSE", "LABOUR_SALES"],
    areas: [
      { key: "sales", path: "reports/sales", permission: "sales.view" },
      { key: "pos", path: "pos", permission: "pos.view" },
      { key: "rosters", path: "hr/rosters", permission: "rosters.manage" },
      { key: "checklists", path: "food-safety/checklists", permission: "foodsafety.view" },
    ],
  },
  MARKETING: {
    agents: [],
    areas: [
      { key: "promotions", path: "pos/promotions", permission: "pos.manage" },
      { key: "customers", path: "pos/customers", permission: "customers.view" },
      { key: "sales", path: "reports/sales", permission: "sales.view" },
    ],
  },
  PRODUCT_DEVELOPMENT: {
    agents: [],
    areas: [
      { key: "recipes", path: "recipes", permission: "recipes.view" },
      { key: "specifications", path: "food-safety/specifications", permission: "foodsafety.view" },
      { key: "nutrition", path: "nutrition", permission: "nutrition.view" },
    ],
  },
  BUSINESS_DEVELOPMENT: {
    agents: [],
    areas: [
      { key: "profitability", path: "finance/profitability", permission: "pnl.view" },
      { key: "b2bCustomers", path: "b2b/customers", permission: "customers.view" },
      { key: "value", path: "value", permission: "org.settings.manage" },
    ],
  },
  FOOD_SAFETY: {
    agents: ["FOOD_SAFETY"],
    areas: [
      { key: "haccp", path: "food-safety/haccp", permission: "foodsafety.view" },
      { key: "records", path: "food-safety/records", permission: "foodsafety.view" },
      {
        key: "nonConformances",
        path: "food-safety/non-conformances",
        permission: "foodsafety.view",
      },
      { key: "pest", path: "food-safety/pest", permission: "foodsafety.view" },
      { key: "recalls", path: "recalls", permission: "recalls.manage" },
    ],
  },
  QUALITY: {
    agents: [],
    areas: [
      { key: "audits", path: "food-safety/audits", permission: "foodsafety.view" },
      {
        key: "nonConformances",
        path: "food-safety/non-conformances",
        permission: "foodsafety.view",
      },
      { key: "complaints", path: "food-safety/complaints", permission: "foodsafety.view" },
      { key: "labSamples", path: "food-safety/lab-samples", permission: "foodsafety.view" },
      { key: "specifications", path: "food-safety/specifications", permission: "foodsafety.view" },
    ],
  },
  REGULATORY: {
    agents: ["ALLERGEN_LABELS"],
    areas: [
      { key: "regulatory", path: "food-safety/regulatory", permission: "foodsafety.view" },
      { key: "requirements", path: "food-safety/requirements", permission: "foodsafety.view" },
      { key: "nutrition", path: "nutrition", permission: "nutrition.view" },
    ],
  },
  SUPPLY_CHAIN: {
    agents: ["REPLENISHMENT", "WASTE_EXPIRY"],
    areas: [
      { key: "inventory", path: "inventory", permission: "inventory.view" },
      { key: "stock", path: "reports/stock", permission: "inventory.view" },
      { key: "waste", path: "reports/waste", permission: "inventory.view" },
      { key: "forecast", path: "purchasing/forecast", permission: "purchasing.view" },
      { key: "traceability", path: "traceability", permission: "traceability.view" },
    ],
  },
  PRODUCTION: {
    agents: ["PREP_PLANNING"],
    areas: [
      { key: "production", path: "production", permission: "production.view" },
      { key: "productionPlan", path: "production/plan", permission: "production.view" },
      { key: "kitchen", path: "reports/kitchen", permission: "production.view" },
    ],
  },
  FINANCE: {
    agents: ["DELIVERY_PAYOUTS"],
    areas: [
      { key: "pnl", path: "finance/pnl", permission: "pnl.view" },
      { key: "budgets", path: "finance/budgets", permission: "budgets.view" },
      { key: "expenses", path: "finance/expenses", permission: "expenses.view" },
      { key: "payables", path: "purchasing/payables", permission: "payments.manage" },
    ],
  },
  PEOPLE: {
    agents: ["PEOPLE_COMPLIANCE"],
    areas: [
      { key: "employees", path: "hr/employees", permission: "hr.view" },
      { key: "learning", path: "hr/learning", permission: "training.view" },
      { key: "recruitment", path: "hr/recruitment", permission: "recruitment.view" },
      { key: "performance", path: "hr/performance", permission: "performance.view" },
    ],
  },
  CUSTOMER_EXPERIENCE: {
    agents: ["WIN_BACK"],
    areas: [
      { key: "customers", path: "pos/customers", permission: "customers.view" },
      { key: "complaints", path: "food-safety/complaints", permission: "foodsafety.view" },
      { key: "pos", path: "pos", permission: "pos.view" },
    ],
  },
  SUSTAINABILITY: {
    agents: ["UTILITIES"],
    areas: [
      { key: "meters", path: "finance/meters", permission: "expenses.view" },
      { key: "waste", path: "reports/waste", permission: "inventory.view" },
    ],
  },
  MAINTENANCE: {
    agents: [],
    areas: [{ key: "equipment", path: "food-safety/equipment", permission: "foodsafety.view" }],
  },
  DATA_SYSTEMS: {
    agents: ["MASTER_DATA", "GO_LIVE"],
    areas: [
      { key: "catalog", path: "catalog/products", permission: "catalog.view" },
      { key: "imports", path: "catalog/import", permission: "catalog.manage" },
      { key: "settings", path: "settings", permission: "org.settings.manage" },
    ],
  },
};

/** The role that oversees an agent. */
export function roleOfAgent(kind: AgentKindCode): RoleKey {
  return ROLE_KEYS.find((k) => ROLES[k].agents.includes(kind))!;
}

export const roleSettingsSchema = z.object({
  name: optionalText(80),
  mandate: optionalText(1000),
  managerUserId: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || null),
  enabled: z
    .union([z.literal("on"), z.literal("true"), z.literal(""), z.boolean()])
    .optional()
    .transform((v) => v === "on" || v === "true" || v === true),
});

export const roleNoteSchema = z.object({ body: requiredText(2000) });
