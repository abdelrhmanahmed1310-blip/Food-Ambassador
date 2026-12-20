import type { AgentKindCode } from "./rules";

/**
 * What each kind of agent proposal is, which agents make it, who decides it
 * and what approving it does (DECISIONS.md ADR-259). Read by outside agents
 * over MCP so they explain a proposal correctly and propose follow-ups that
 * are valid the first time. Plain facts about the app; no tenant data.
 */
export interface ProposalKindInfo {
  agents: readonly AgentKindCode[];
  /** Who may decide it (the person who would do the work by hand). */
  decidedBy: string;
  /** What approving it does; rejecting changes nothing unless said. */
  onApprove: string;
  /** Whether the agent may carry it out by itself within limits (autonomy ACT). */
  mayActAlone: boolean;
}

export const PROPOSAL_CATALOG = {
  REORDER: {
    agents: ["REPLENISHMENT"],
    decidedBy: "Whoever orders for the warehouse (purchasing.manage there).",
    onApprove: "Creates draft purchase orders from the warehouse's reorder plan, one per supplier.",
    mayActAlone: false,
  },
  PURCHASE_ORDER: {
    agents: ["REPLENISHMENT"],
    decidedBy: "Whoever orders for the warehouse (purchasing.manage there).",
    onApprove: "Submits the draft purchase order the agent prepared; rejecting cancels that draft.",
    mayActAlone: true,
  },
  CREDIT_REQUEST: {
    agents: ["INVOICE_MATCHING"],
    decidedBy: "Whoever approves invoice exceptions (invoices.manage).",
    onApprove:
      "Approves the invoice exception with a note that a credit note is requested from the supplier for the differences.",
    mayActAlone: true,
  },
  RAISE_NC: {
    agents: ["FOOD_SAFETY"],
    decidedBy: "Whoever records food safety at the branch (foodsafety.record there).",
    onApprove: "Raises a non-conformance at the branch with the agent's reason and severity.",
    mayActAlone: true,
  },
  PRICE_CHANGE: {
    agents: ["MENU_MARGIN"],
    decidedBy: "Whoever manages recipes (recipes.manage).",
    onApprove: "Adds the new menu price to the dish, starting after the agent's notice days.",
    mayActAlone: true,
  },
  RECIPE_CHANGE: {
    agents: ["MENU_MARGIN"],
    decidedBy: "Whoever manages recipes (recipes.manage).",
    onApprove:
      "Makes a new draft recipe version with the cheaper same-food ingredient, for a person to check and activate.",
    mayActAlone: false,
  },
  ROSTER_DRAFT: {
    agents: ["LABOUR_SALES"],
    decidedBy: "Whoever manages the branch's rosters (rosters.manage there).",
    onApprove:
      "Adds next week's shifts as drafts from the proposal (a recent week's pattern trimmed to the forecast), for the manager to adjust and publish; shifts that no longer fit are left out; nothing is published.",
    mayActAlone: false,
  },
  RFQ: {
    agents: ["SUPPLIER_PRICES"],
    decidedBy: "Whoever may order for the warehouse (purchasing.manage there).",
    onApprove:
      "Creates a draft request for quotation with the products whose prices rose and the other approved suppliers of them invited, for a person to send; nothing is ordered.",
    mayActAlone: false,
  },
  LEAD_TIME: {
    agents: ["SUPPLIER_DELIVERY"],
    decidedBy: "Whoever manages suppliers (suppliers.manage).",
    onApprove:
      "Sets the supplier's lead time to the days its deliveries took (the median from approval to receipt); reorder planning orders that much ahead. Items with their own lead time keep it.",
    mayActAlone: false,
  },
  AVAILABILITY: {
    agents: ["SOLD_OUT"],
    decidedBy: "Whoever manages the menu (menu.manage), or the branch's POS (pos.manage there).",
    onApprove:
      "Marks the menu item sold out on the till at that branch, or puts an item marked sold out back on sale; an item not offered at the branch is not changed.",
    mayActAlone: true,
  },
  PRODUCE: {
    agents: ["PREP_PLANNING", "SOLD_OUT"],
    decidedBy: "Whoever may produce in the kitchen (production.manage there).",
    onApprove:
      "Creates a planned production order for each preparation in the plan, for today; nothing is consumed until a person completes it.",
    mayActAlone: true,
  },
  TRANSFER: {
    agents: ["WASTE_EXPIRY"],
    decidedBy: "Whoever may move stock out of the source warehouse (inventory.transfer there).",
    onApprove:
      "Creates a draft shipment of the expiring lot to the warehouse that uses it, for a person to dispatch.",
    mayActAlone: true,
  },
  ROSTER_REVIEW: {
    agents: ["LABOUR_SALES"],
    decidedBy: "Whoever manages the branch's rosters (rosters.manage there).",
    onApprove: "Records that the roster is being reviewed; nothing in the roster is changed.",
    mayActAlone: false,
  },
  SUPPLIER_SWITCH: {
    agents: ["SUPPLIER_PRICES"],
    decidedBy: "Whoever manages suppliers (suppliers.manage).",
    onApprove: "Makes the cheaper approved supplier the product's preferred supplier.",
    mayActAlone: true,
  },
  WIN_BACK_CAMPAIGN: {
    agents: ["WIN_BACK"],
    decidedBy: "Whoever manages customers (customers.manage).",
    onApprove:
      "Creates a customer segment of consenting lapsed regulars and a draft campaign on it; nothing is sent until a person sends the campaign.",
    mayActAlone: false,
  },
  PAYOUT_CLAIM: {
    agents: ["DELIVERY_PAYOUTS"],
    decidedBy: "Whoever manages payments (payments.manage).",
    onApprove: "Records the claim to raise with the delivery platform; nothing is sent.",
    mayActAlone: false,
  },
  HOLD_TILL: {
    agents: ["DAILY_CLOSE"],
    decidedBy: "Whoever manages the branch's POS (pos.manage there).",
    onApprove:
      "Holds the till left open: no new orders on it until someone counts and closes the shift.",
    mayActAlone: true,
  },
  RELABEL: {
    agents: ["ALLERGEN_LABELS"],
    decidedBy: "Whoever makes labels (nutrition.manage and recipes.view).",
    onApprove: "Generates a new label from the recipe, waiting for a second person's review.",
    mayActAlone: true,
  },
  DATA_FIX: {
    agents: ["MASTER_DATA"],
    decidedBy: "Whoever keeps the catalog (catalog.manage).",
    onApprove:
      "Records that the data is being fixed; for duplicates, the inbox offers to keep one product and archive the unused others.",
    mayActAlone: false,
  },
  FOLLOW_UP: {
    agents: [
      "REPLENISHMENT",
      "DAILY_CLOSE",
      "INVOICE_MATCHING",
      "FOOD_SAFETY",
      "MENU_MARGIN",
      "WASTE_EXPIRY",
      "LABOUR_SALES",
      "SUPPLIER_PRICES",
      "WIN_BACK",
      "DELIVERY_PAYOUTS",
      "ALLERGEN_LABELS",
      "MASTER_DATA",
      "PEOPLE_COMPLIANCE",
      "UTILITIES",
      "USAGE_VARIANCE",
      "GO_LIVE",
      "SUPPLIER_DELIVERY",
      "PREP_PLANNING",
      "SOLD_OUT",
    ],
    decidedBy:
      "Whoever could do the agent's own work, or a settings manager (org.settings.manage).",
    onApprove:
      "Records that a person takes the next step on; the app changes nothing else. Made by the people compliance and utilities agents, by Claude investigations, and by outside agents with propose_follow_up.",
    mayActAlone: false,
  },
} as const satisfies Record<string, ProposalKindInfo>;

export type CatalogKind = keyof typeof PROPOSAL_CATALOG;

/** The steps an outside agent may suggest with propose_follow_up (ADR-184). */
export const FOLLOW_UP_STEPS = {
  MESSAGE: "A message for a person to send (to a supplier, a team, a customer).",
  CHECK: "Something for a person to look at, with the figures that prompt it.",
  CHANGE: "A change for a person to consider making in the app.",
} as const;

/** The fields of propose_follow_up, with their limits (ADR-184). */
export const FOLLOW_UP_FIELDS = [
  { name: "runId", required: true, note: "A run from list_agent_runs or get_agent_run." },
  { name: "kind", required: true, note: "MESSAGE, CHECK or CHANGE." },
  { name: "title", required: true, maxLength: 200, note: "Short and specific." },
  {
    name: "body",
    required: true,
    maxLength: 2000,
    note: "What to do, with the figures from the run's findings it relies on.",
  },
  { name: "titleAr", required: false, maxLength: 200, note: "The title in Arabic." },
  { name: "bodyAr", required: false, maxLength: 2000, note: "The body in Arabic." },
  { name: "source", required: false, maxLength: 80, note: "Who suggests it (your name)." },
] as const;

/** One example per step kind, as an outside agent would send it. */
export const FOLLOW_UP_EXAMPLES = [
  {
    kind: "CHECK",
    title: "Check the till counts at Downtown",
    body: "The run found cash differences on 3 of the last 7 days at Downtown (largest 42.50). Check the till counts against the shift reports for those days.",
  },
  {
    kind: "MESSAGE",
    title: "Ask Fresh Farms about the tomato price",
    body: "Tomatoes rose 18% (2.40 to 2.83 per kg) since last month. Ask Fresh Farms whether the rise is seasonal and for how long.",
  },
  {
    kind: "CHANGE",
    title: "Raise the minimum for milk at Central Kitchen",
    body: "Milk ran out twice this week before the reorder arrived. Consider raising its minimum from 20 to 30 litres.",
  },
] as const;
