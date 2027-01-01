import { z } from "zod";
import { optionalText } from "@/modules/shared/schemas";
import { ROLE_KEYS, type RoleKey } from "./roles";

/**
 * Intelligence Hub (DECISIONS.md ADR-325): routing a request to the roles
 * that cover it. Pure rules.
 */

export const HUB_TOPICS = [
  "FOOD_COST",
  "WASTE",
  "PROCUREMENT",
  "FOOD_SAFETY",
  "COMPLIANCE",
  "SALES",
  "PEOPLE",
  "PROFITABILITY",
  "GENERAL",
] as const;
export type HubTopic = (typeof HUB_TOPICS)[number];

/** The roles asked, in order; the first with findings leads. GENERAL asks every role. */
export const TOPIC_ROLES: Record<HubTopic, readonly RoleKey[]> = {
  FOOD_COST: ["FOOD_COST", "PROCUREMENT", "CULINARY_MENU", "OPERATIONS"],
  WASTE: ["SUPPLY_CHAIN", "PRODUCTION", "SUSTAINABILITY", "FOOD_COST"],
  PROCUREMENT: ["PROCUREMENT", "SUPPLY_CHAIN", "FINANCE"],
  FOOD_SAFETY: ["FOOD_SAFETY", "QUALITY", "MAINTENANCE", "PEOPLE"],
  COMPLIANCE: ["REGULATORY", "FOOD_SAFETY", "QUALITY", "DATA_SYSTEMS"],
  SALES: ["MARKETING", "CUSTOMER_EXPERIENCE", "CULINARY_MENU", "OPERATIONS"],
  PEOPLE: ["PEOPLE", "OPERATIONS", "FINANCE"],
  PROFITABILITY: ["FINANCE", "FOOD_COST", "OPERATIONS", "BUSINESS_DEVELOPMENT"],
  GENERAL: ROLE_KEYS,
};

/** Words that point a free-text question at a topic, in English and Arabic. */
const KEYWORDS: Record<Exclude<HubTopic, "GENERAL">, string[]> = {
  FOOD_COST: [
    "food cost",
    "recipe cost",
    "cost of goods",
    "cogs",
    "usage",
    "variance",
    "تكلفة الغذاء",
    "تكلفة الوصفة",
    "الاستهلاك",
  ],
  WASTE: [
    "waste",
    "expiry",
    "expired",
    "spoil",
    "wastage",
    "هدر",
    "الهدر",
    "انتهاء",
    "منتهي",
    "تالف",
  ],
  PROCUREMENT: [
    "supplier",
    "purchase",
    "procure",
    "price rise",
    "invoice",
    "delivery",
    "مورد",
    "الموردين",
    "شراء",
    "المشتريات",
    "فاتورة",
    "توريد",
  ],
  FOOD_SAFETY: [
    "food safety",
    "haccp",
    "temperature",
    "hygiene",
    "pest",
    "recall",
    "non-conformance",
    "سلامة الغذاء",
    "هاسب",
    "حرارة",
    "نظافة",
    "آفات",
    "استدعاء",
  ],
  COMPLIANCE: [
    "compliance",
    "regulation",
    "regulatory",
    "label",
    "allergen",
    "requirement",
    "audit",
    "امتثال",
    "تنظيم",
    "ملصق",
    "مسببات الحساسية",
    "متطلبات",
    "تدقيق",
  ],
  SALES: [
    "sales",
    "customer",
    "promotion",
    "marketing",
    "revenue",
    "menu",
    "مبيعات",
    "عملاء",
    "العملاء",
    "عرض",
    "تسويق",
    "إيرادات",
    "القائمة",
  ],
  PEOPLE: [
    "staff",
    "employee",
    "training",
    "roster",
    "labour",
    "labor",
    "hiring",
    "موظف",
    "الموظفين",
    "تدريب",
    "جدول",
    "عمالة",
    "توظيف",
  ],
  PROFITABILITY: [
    "profit",
    "margin",
    "loss",
    "break-even",
    "budget",
    "cash",
    "ربح",
    "الربحية",
    "هامش",
    "خسارة",
    "التعادل",
    "موازنة",
  ],
};

/** The topic a question points at: the one with most keyword hits, or GENERAL. */
export function routeQuestion(question: string): HubTopic {
  const q = question.toLowerCase();
  let best: HubTopic = "GENERAL";
  let hits = 0;
  for (const topic of Object.keys(KEYWORDS) as Array<Exclude<HubTopic, "GENERAL">>) {
    const n = KEYWORDS[topic].filter((w) => q.includes(w)).length;
    if (n > hits) {
      best = topic;
      hits = n;
    }
  }
  return best;
}

/**
 * The role an attention item belongs to, by the page it points at (longest
 * prefix first); null when no role covers it.
 */
const PATH_ROLES: Array<[string, RoleKey]> = [
  ["food-safety/audits", "QUALITY"],
  ["food-safety/complaints", "QUALITY"],
  ["food-safety/equipment", "MAINTENANCE"],
  ["food-safety", "FOOD_SAFETY"],
  ["recalls", "FOOD_SAFETY"],
  ["purchasing/payables", "FINANCE"],
  ["purchasing/reorder", "SUPPLY_CHAIN"],
  ["purchasing", "PROCUREMENT"],
  ["suppliers", "PROCUREMENT"],
  ["inventory", "SUPPLY_CHAIN"],
  ["trade", "SUPPLY_CHAIN"],
  ["pos", "OPERATIONS"],
  ["b2b", "FINANCE"],
  ["recipes/labels", "REGULATORY"],
  ["recipes/allergens", "REGULATORY"],
  ["catalog/products", "REGULATORY"],
  ["recipes", "FOOD_COST"],
];
export function roleOfPath(href: string): RoleKey | null {
  const path = href.replace(/^\/+/, "").split("?")[0];
  const hit = PATH_ROLES.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  return hit ? hit[1] : null;
}

/** What a finding rests on: a record in the system, or something a person wrote. */
export type FindingBasis = "RECORD" | "PROVIDED";
export type Finding =
  | { type: "PROPOSAL"; basis: "RECORD"; agent: string; title: string; id: string }
  | { type: "ATTENTION"; basis: "RECORD"; key: string; count: number; href: string }
  | {
      type: "RECOMMENDATION";
      basis: "RECORD";
      id: string;
      number: string;
      issue: string;
      stage: string;
    }
  | { type: "NOTE"; basis: "PROVIDED"; body: string };

export const hubRequestSchema = z.object({
  question: optionalText(500),
  topic: z
    .union([z.literal(""), z.enum(HUB_TOPICS)])
    .optional()
    .transform((v) => v || null),
  /** Asked of one role, from its workspace (ADR-326). */
  role: z
    .union([z.literal(""), z.enum(ROLE_KEYS)])
    .optional()
    .transform((v) => v || null),
});

/** At most this many findings of each type per role, so a step stays readable. */
export const PER_TYPE_LIMIT = 5;
