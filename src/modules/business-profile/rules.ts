import { z } from "zod";
import type { GoLiveStep } from "@/modules/agents/go-live-rules";
import type { AgentKindCode } from "@/modules/agents/rules";
import type { TileKey } from "@/modules/controltower/rules";

/**
 * The onboarding wizard (DECISIONS.md ADR-315): what a business tells us about
 * itself, and what that recommends — modules, agents, Control Tower figures,
 * jurisdictions to cover and a 30-day set-up roadmap. Pure rules: nothing here
 * states a regulation, and every recommendation is a suggestion the person
 * applies or ignores.
 */

export const INDUSTRIES = [
  "RESTAURANT_CAFE",
  "CLOUD_KITCHEN",
  "HOTEL_CATERING",
  "MANUFACTURER",
  "IMPORTER_EXPORTER",
  "DISTRIBUTOR",
  "RETAILER",
  "SUPPLIER",
  "STARTUP",
  "CONSULTANT",
] as const;
export type Industry = (typeof INDUSTRIES)[number];

/** Saudi Arabia, Egypt and the GCC first, then a few others; any ISO code is accepted. */
export const COUNTRY_CHOICES = ["SA", "EG", "AE", "KW", "QA", "BH", "OM", "JO"] as const;
export const EMPLOYEE_BANDS = ["1_10", "11_50", "51_200", "201_1000", "1000_PLUS"] as const;
export const REVENUE_BANDS = ["UNDER_1M", "1M_5M", "5M_20M", "20M_100M", "OVER_100M"] as const;
export const PRODUCT_CATEGORIES = [
  "BAKERY",
  "DAIRY",
  "MEAT_POULTRY",
  "SEAFOOD",
  "PRODUCE",
  "BEVERAGES",
  "READY_MEALS",
  "DRY_GOODS",
  "FROZEN",
  "CONFECTIONERY",
] as const;
export const OPERATING_MODELS = [
  "DINE_IN",
  "TAKEAWAY",
  "DELIVERY",
  "CATERING",
  "RETAIL",
  "WHOLESALE",
  "MANUFACTURING",
  "IMPORT",
  "EXPORT",
] as const;
export const EXISTING_SYSTEMS = [
  "POS",
  "ERP",
  "ACCOUNTING",
  "INVENTORY",
  "SPREADSHEETS",
  "PAPER",
] as const;
export const CHALLENGES = [
  "FOOD_COST",
  "WASTE",
  "STOCK_OUTS",
  "FOOD_SAFETY",
  "COMPLIANCE",
  "SUPPLIER_QUALITY",
  "STAFF_TRAINING",
  "LABOUR_COST",
  "GROWTH",
  "ENERGY",
] as const;
export const CERTIFICATIONS = [
  "HACCP",
  "ISO_22000",
  "FSSC_22000",
  "BRCGS",
  "HALAL",
  "GMP",
] as const;
export const PRIORITIES = [
  "PROFITABILITY",
  "FOOD_SAFETY",
  "COMPLIANCE",
  "EFFICIENCY",
  "GROWTH",
  "SUSTAINABILITY",
] as const;
export type Challenge = (typeof CHALLENGES)[number];

const multi = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.array(z.string()), z.string()])
    .optional()
    .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).filter(Boolean))
    .pipe(z.array(z.enum(values, { error: "invalidOption" })))
    .transform((v) => [...new Set(v)]);
const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.enum(values, { error: "invalidOption" }).optional());

export const profileSchema = z.object({
  industry: z.enum(INDUSTRIES, { error: "invalidOption" }),
  countries: z
    .union([z.array(z.string()), z.string()])
    .transform((v) => (Array.isArray(v) ? v : v.split(/[\s,]+/)))
    .transform((v) => [...new Set(v.map((c) => c.trim().toUpperCase()).filter(Boolean))])
    .pipe(
      z
        .array(z.string().regex(/^[A-Z]{2}$/, { error: "invalidCountry" }))
        .min(1, { error: "chooseCountry" })
        .max(30),
    ),
  employeesBand: optionalEnum(EMPLOYEE_BANDS),
  locations: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? Number(v) : undefined))
    .pipe(z.number({ error: "invalidNumber" }).int().min(1).max(100000).optional()),
  revenueBand: optionalEnum(REVENUE_BANDS),
  productCategories: multi(PRODUCT_CATEGORIES),
  operatingModels: multi(OPERATING_MODELS),
  existingSystems: multi(EXISTING_SYSTEMS),
  challenges: multi(CHALLENGES),
  certifications: multi(CERTIFICATIONS),
  priorities: multi(PRIORITIES),
});
export type ProfileInput = z.infer<typeof profileSchema>;

// ─── Recommendations ───

const FOOD_SERVICE: Industry[] = ["RESTAURANT_CAFE", "CLOUD_KITCHEN", "HOTEL_CATERING"];
const TRADE: Industry[] = ["MANUFACTURER", "IMPORTER_EXPORTER", "DISTRIBUTOR", "SUPPLIER"];

/** Switchable modules (ADR-137) that fit the business; the rest may be hidden if the person chooses. */
export function recommendedModules(p: Pick<ProfileInput, "industry" | "employeesBand">): string[] {
  const m = new Set(["agents", "safety", "reports", "catalog", "finance"]);
  if (p.industry !== "CONSULTANT") ["inventory", "purchasing"].forEach((k) => m.add(k));
  if (FOOD_SERVICE.includes(p.industry) || p.industry === "STARTUP")
    ["pos", "kitchen"].forEach((k) => m.add(k));
  if (p.industry === "RETAILER") m.add("pos");
  if (p.industry === "MANUFACTURER") m.add("kitchen");
  if (TRADE.includes(p.industry)) m.add("b2b");
  if (p.employeesBand && p.employeesBand !== "1_10") m.add("hr");
  // The point of sale sells menu items, which live in the kitchen module.
  if (m.has("pos")) m.add("kitchen");
  return [...m];
}

const AGENTS_BY_INDUSTRY: Record<Industry, AgentKindCode[]> = {
  RESTAURANT_CAFE: [
    "REPLENISHMENT",
    "DAILY_CLOSE",
    "FOOD_SAFETY",
    "MENU_MARGIN",
    "WASTE_EXPIRY",
    "INVOICE_MATCHING",
  ],
  CLOUD_KITCHEN: [
    "REPLENISHMENT",
    "DELIVERY_PAYOUTS",
    "MENU_MARGIN",
    "WASTE_EXPIRY",
    "PREP_PLANNING",
    "FOOD_SAFETY",
  ],
  HOTEL_CATERING: [
    "REPLENISHMENT",
    "FOOD_SAFETY",
    "MENU_MARGIN",
    "WASTE_EXPIRY",
    "LABOUR_SALES",
    "UTILITIES",
  ],
  MANUFACTURER: [
    "REPLENISHMENT",
    "FOOD_SAFETY",
    "SUPPLIER_DELIVERY",
    "SUPPLIER_PRICES",
    "ALLERGEN_LABELS",
    "USAGE_VARIANCE",
  ],
  IMPORTER_EXPORTER: [
    "REPLENISHMENT",
    "SUPPLIER_PRICES",
    "SUPPLIER_DELIVERY",
    "WASTE_EXPIRY",
    "INVOICE_MATCHING",
  ],
  DISTRIBUTOR: [
    "REPLENISHMENT",
    "SUPPLIER_PRICES",
    "SUPPLIER_DELIVERY",
    "WASTE_EXPIRY",
    "WIN_BACK",
    "INVOICE_MATCHING",
  ],
  RETAILER: ["REPLENISHMENT", "WASTE_EXPIRY", "DAILY_CLOSE", "SUPPLIER_PRICES", "INVOICE_MATCHING"],
  SUPPLIER: ["REPLENISHMENT", "SUPPLIER_PRICES", "WASTE_EXPIRY", "WIN_BACK", "MASTER_DATA"],
  STARTUP: ["MASTER_DATA", "FOOD_SAFETY", "MENU_MARGIN", "REPLENISHMENT"],
  CONSULTANT: ["FOOD_SAFETY"],
};

const AGENTS_BY_CHALLENGE: Record<Challenge, AgentKindCode[]> = {
  FOOD_COST: ["MENU_MARGIN", "USAGE_VARIANCE"],
  WASTE: ["WASTE_EXPIRY"],
  STOCK_OUTS: ["REPLENISHMENT", "SOLD_OUT"],
  FOOD_SAFETY: ["FOOD_SAFETY"],
  COMPLIANCE: ["FOOD_SAFETY", "ALLERGEN_LABELS", "PEOPLE_COMPLIANCE"],
  SUPPLIER_QUALITY: ["SUPPLIER_DELIVERY", "SUPPLIER_PRICES"],
  STAFF_TRAINING: ["PEOPLE_COMPLIANCE"],
  LABOUR_COST: ["LABOUR_SALES"],
  GROWTH: ["WIN_BACK"],
  ENERGY: ["UTILITIES"],
};

/** At most 8 agents: the go-live agent first, then the stated challenges, then the industry's usual ones. */
export function recommendedAgents(
  p: Pick<ProfileInput, "industry" | "challenges">,
): AgentKindCode[] {
  const out = new Set<AgentKindCode>(["GO_LIVE"]);
  for (const c of p.challenges) for (const a of AGENTS_BY_CHALLENGE[c]) out.add(a);
  for (const a of AGENTS_BY_INDUSTRY[p.industry]) out.add(a);
  return [...out].slice(0, 8);
}

const TILES_BY_FOCUS: Record<"safety" | "stock" | "cost" | "people", TileKey[]> = {
  safety: ["FOOD_SAFETY_SCORE", "CRITICAL_NCS", "OVERDUE_CAPA", "CHECKLISTS_ON_TIME"],
  stock: ["EXPIRING_STOCK", "WASTE_SHARE"],
  cost: ["FOOD_COST", "USAGE_VARIANCE"],
  people: ["TRAINING_COMPLIANCE"],
};

/** The Control Tower figures to watch first. */
export function recommendedFigures(p: Pick<ProfileInput, "industry" | "employeesBand">): TileKey[] {
  const out: TileKey[] = [...TILES_BY_FOCUS.safety];
  if (p.industry === "CONSULTANT") return [...out, "AUDIT_SCORE", "AUDITS_OVERDUE"];
  out.push(...TILES_BY_FOCUS.stock);
  if (
    FOOD_SERVICE.includes(p.industry) ||
    p.industry === "MANUFACTURER" ||
    p.industry === "STARTUP"
  )
    out.push(...TILES_BY_FOCUS.cost);
  if (TRADE.includes(p.industry)) out.push("SCARS_OVERDUE", "LAB_OUT_OF_SPEC");
  if (p.employeesBand && p.employeesBand !== "1_10") out.push(...TILES_BY_FOCUS.people);
  return out;
}

/** Whether the go-live checklist should look for employees and business customers. */
export function goLiveChecks(p: Pick<ProfileInput, "industry" | "employeesBand">) {
  return {
    checkEmployees: p.industry !== "CONSULTANT" && p.employeesBand !== "1_10",
    checkFoodSafety: true,
    checkBusinessCustomers: TRADE.includes(p.industry),
  };
}

/** Steps that make no sense for the business (no menu for a distributor). */
export function stepApplies(step: GoLiveStep, industry: Industry): boolean {
  if (
    (step === "RECIPES" || step === "MENU") &&
    !(FOOD_SERVICE.includes(industry) || industry === "MANUFACTURER" || industry === "STARTUP")
  )
    return false;
  if (industry === "CONSULTANT")
    return step === "BRANCHES" || step === "FOOD_SAFETY" || step === "EMPLOYEES";
  return true;
}

export type RoadmapItem =
  | { week: 1 | 2 | 3 | 4; kind: "STEP"; step: GoLiveStep; done: boolean; link: string }
  | { week: 1 | 2 | 3 | 4; kind: "TASK"; task: RoadmapTask; done: boolean; link: string };
export type RoadmapTask =
  | "COMPLETE_PROFILE"
  | "ENTER_REQUIREMENTS"
  | "SWITCH_ON_AGENTS"
  | "SCHEDULE_CHECKLISTS"
  | "REVIEW_CONTROL_TOWER"
  | "SET_VALUE_TARGETS";

/**
 * The 30-day roadmap: the set-up steps that apply, in their order, spread over
 * four weeks, with the first habits after them. `done` comes from the data.
 */
export function roadmap(
  industry: Industry,
  steps: Array<{ step: GoLiveStep; done: boolean; link: string }>,
  facts: { profileComplete: boolean; requirements: number; agentsOn: number; schedules: number },
): RoadmapItem[] {
  const applicable = steps.filter((s) => stepApplies(s.step, industry));
  const week = (i: number): 1 | 2 | 3 => (i < 4 ? 1 : i < 8 ? 2 : 3);
  return [
    {
      week: 1,
      kind: "TASK",
      task: "COMPLETE_PROFILE",
      done: facts.profileComplete,
      link: "settings/business-profile",
    },
    ...applicable.map((s, i) => ({ week: week(i), kind: "STEP" as const, ...s })),
    { week: 3, kind: "TASK", task: "SWITCH_ON_AGENTS", done: facts.agentsOn > 1, link: "agents" },
    {
      week: 3,
      kind: "TASK",
      task: "SCHEDULE_CHECKLISTS",
      done: facts.schedules > 0,
      link: "food-safety/checklists",
    },
    {
      week: 4,
      kind: "TASK",
      task: "ENTER_REQUIREMENTS",
      done: facts.requirements > 0,
      link: "food-safety/requirements",
    },
    { week: 4, kind: "TASK", task: "REVIEW_CONTROL_TOWER", done: false, link: "control-tower" },
    { week: 4, kind: "TASK", task: "SET_VALUE_TARGETS", done: false, link: "agents/performance" },
  ];
}
