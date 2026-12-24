import type { Grant } from "@/modules/access/authorize";
import { ORGANIZATION_READ_PERMISSIONS } from "@/modules/access/permissions";

/**
 * The assistant in context (DECISIONS.md ADR-306): the page a question is
 * asked from, the person's roles and their branch go with it, so answers start
 * where the person is. The context only steers; the tools still return only
 * what the person may see.
 */
export const AREAS = [
  "OVERVIEW",
  "NON_CONFORMANCES",
  "MONITORING",
  "HACCP",
  "AUDITS",
  "DOCUMENTS",
  "FOOD_SAFETY",
  "PURCHASING",
  "STOCK",
  "RECIPES",
  "SALES",
  "PEOPLE",
  "REPORTS",
  "AGENTS",
  "GENERAL",
] as const;
export type Area = (typeof AREAS)[number];

/** Longest prefix first: a page under /o/<slug>/ and the area it belongs to. */
const PREFIXES: ReadonlyArray<[string, Area]> = [
  ["food-safety/non-conformances", "NON_CONFORMANCES"],
  ["food-safety/checklists", "MONITORING"],
  ["food-safety/records", "MONITORING"],
  ["food-safety/runs", "MONITORING"],
  ["food-safety/checkpoints", "MONITORING"],
  ["food-safety/equipment", "MONITORING"],
  ["food-safety/haccp", "HACCP"],
  ["food-safety/audits", "AUDITS"],
  ["food-safety/complaints", "AUDITS"],
  ["food-safety/documents", "DOCUMENTS"],
  ["food-safety", "FOOD_SAFETY"],
  ["control-tower", "OVERVIEW"],
  ["attention", "OVERVIEW"],
  ["suppliers", "PURCHASING"],
  ["purchasing", "PURCHASING"],
  ["inventory", "STOCK"],
  ["warehouses", "STOCK"],
  ["recipes", "RECIPES"],
  ["menu", "RECIPES"],
  ["production", "RECIPES"],
  ["nutrition", "RECIPES"],
  ["pos", "SALES"],
  ["sales", "SALES"],
  ["hr", "PEOPLE"],
  ["my", "PEOPLE"],
  ["reports", "REPORTS"],
  ["agents", "AGENTS"],
];

/** The area of a page, from its path below the organization ("food-safety/haccp/…"). */
export function areaForPath(path: string | null | undefined): Area {
  if (path === null || path === undefined) return "GENERAL";
  const p = path
    .replace(/^\/+/, "")
    .replace(/^o\/[^/]+\/?/, "")
    .split(/[?#]/)[0];
  if (p === "") return "OVERVIEW";
  for (const [prefix, area] of PREFIXES)
    if (p === prefix || p.startsWith(`${prefix}/`)) return area;
  return "GENERAL";
}

/**
 * The one branch a person works in, when all their roles are held at that
 * branch; null when they work across branches or the organization.
 * Organization-wide read grants (ADR-027) say nothing about where they work.
 */
export function homeBranchId(grants: readonly Grant[]): string | null {
  const scoped = grants.filter((g) => !ORGANIZATION_READ_PERMISSIONS.has(g.permission));
  if (scoped.length === 0) return null;
  const branches = new Set<string>();
  for (const g of scoped) {
    if (g.scope.type !== "BRANCH") return null;
    branches.add(g.scope.branchId);
  }
  return branches.size === 1 ? [...branches][0]! : null;
}

const AREA_TEXT: Record<Area, string> = {
  OVERVIEW: "the overview and Control Tower (figures across the business)",
  NON_CONFORMANCES: "non-conformances and corrective and preventive actions",
  MONITORING: "food safety monitoring: readings, checklists and equipment",
  HACCP: "HACCP plans",
  AUDITS: "audits and customer complaints",
  DOCUMENTS: "food safety documents and SOPs",
  FOOD_SAFETY: "food safety",
  PURCHASING: "suppliers and purchasing",
  STOCK: "stock and warehouses",
  RECIPES: "recipes, menu, production and nutrition",
  SALES: "sales and the point of sale",
  PEOPLE: "people, rosters and training",
  REPORTS: "reports",
  AGENTS: "the agents",
  GENERAL: "the app",
};

/**
 * The context block for the system prompt (not cached: it changes per
 * person and page). Plain facts only, from the app; no personal details.
 */
export function contextBlock(c: { area: Area; roles: string[]; branch: string | null }): string {
  return [
    "Context for this question (from the app, not from the person):",
    `- They are asking from the part of the app about ${AREA_TEXT[c.area]}. Start there unless the question is about something else.`,
    c.roles.length ? `- Their roles: ${c.roles.join(", ")}.` : "",
    c.branch
      ? `- They work at branch ${c.branch}; for branch figures, use that branch unless they name another.`
      : "- They work across branches; ask or show by branch when it matters.",
  ]
    .filter(Boolean)
    .join("\n");
}
