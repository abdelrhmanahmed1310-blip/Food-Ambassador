/**
 * What became of an approved agent proposal (DECISIONS.md ADR-245). Pure:
 * the service loads the documents the approval made or changed (the outcome
 * keys approval saves in the proposal's detail, or its entity); these rules
 * read their state now. DONE: the work is finished (order received, label
 * approved, shipment received…); IN_PROGRESS: started, waiting on a person
 * (order on its way, draft recipe not activated…); STOPPED: cancelled,
 * rejected or the document is gone. Proposals that make no document (roster
 * reviews, payout claims, follow-ups) and rejected ones have no outcome.
 */

export type OutcomeState = "DONE" | "IN_PROGRESS" | "STOPPED";

export const OUTCOME_STEPS = [
  "ORDER_DRAFT",
  "ORDER_AWAITING_APPROVAL",
  "ORDER_AWAITING_DELIVERY",
  "ORDER_PART_RECEIVED",
  "ORDER_RECEIVED",
  "ORDER_CANCELLED",
  "SHIPMENT_NOT_DISPATCHED",
  "SHIPMENT_IN_TRANSIT",
  "SHIPMENT_RECEIVED",
  "SHIPMENT_CANCELLED",
  "PRODUCTION_PLANNED",
  "PRODUCTION_DONE",
  "PRODUCTION_CANCELLED",
  "LABEL_IN_REVIEW",
  "LABEL_APPROVED",
  "LABEL_REJECTED",
  "RECIPE_DRAFT",
  "RECIPE_ACTIVE",
  "RECIPE_DISCARDED",
  "PRICE_SCHEDULED",
  "PRICE_IN_EFFECT",
  "TILL_HELD",
  "TILL_CLOSED",
  "NC_OPEN",
  "NC_CLOSED",
  "CAMPAIGN_DRAFT",
  "CAMPAIGN_SCHEDULED",
  "CAMPAIGN_SENT",
  "CAMPAIGN_CANCELLED",
  "SUPPLIER_PREFERRED",
  "INVOICE_DRAFT",
  "INVOICE_POSTED",
  "INVOICE_CANCELLED",
  "DOCUMENT_GONE",
] as const;
export type OutcomeStep = (typeof OUTCOME_STEPS)[number];

export interface Outcome {
  state: OutcomeState;
  step: OutcomeStep;
  /** The document's number where it has one (PO-…, SH-…, label no.). */
  ref: string | null;
  /** Page under /o/{org}/ to open it. */
  link: string | null;
}

export interface OutcomeDocs {
  orders: Map<string, { status: string; number: string }>;
  shipments: Map<string, { status: string; number: string }>;
  labels: Map<string, { status: string; labelNo: number | string; recipeId: string }>;
  versions: Map<string, { status: string; activatedAt: Date | null; recipeId: string }>;
  shifts: Map<string, { status: string; number: string }>;
  ncs: Map<string, { status: string; number: string }>;
  campaigns: Map<string, { status: string }>;
  invoices: Map<string, { status: string; number: string | null }>;
  productions: Map<string, { status: string; number: string }>;
}

export interface ProposalForOutcome {
  kind: string;
  status: string;
  entityId: string | null;
  detail: unknown;
}

/** The document ids an outcome needs, by type; the service loads them in one go. */
export function outcomeRefs(p: ProposalForOutcome) {
  const d = (p.detail ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  if (p.status !== "APPROVED") return {};
  switch (p.kind) {
    case "PURCHASE_ORDER":
      return { orders: p.entityId ? [p.entityId] : [] };
    case "REORDER":
      return { orders: Array.isArray(d.createdOrders) ? (d.createdOrders as string[]) : [] };
    case "TRANSFER":
      return { shipments: [str(d.shipmentId)].filter((x): x is string => !!x) };
    case "PRODUCE":
      return {
        productions: Array.isArray(d.productionOrderIds) ? (d.productionOrderIds as string[]) : [],
      };
    case "RELABEL":
      return { labels: [str(d.labelId)].filter((x): x is string => !!x) };
    case "RECIPE_CHANGE":
      return { versions: [str(d.draftVersionId)].filter((x): x is string => !!x) };
    case "HOLD_TILL":
      return { shifts: [str(d.shiftId) ?? p.entityId].filter((x): x is string => !!x) };
    case "RAISE_NC":
      return { ncs: [str(d.nonConformanceId)].filter((x): x is string => !!x) };
    case "WIN_BACK_CAMPAIGN":
      return { campaigns: [str(d.campaignId)].filter((x): x is string => !!x) };
    case "CREDIT_REQUEST":
      return { invoices: p.entityId ? [p.entityId] : [] };
    default:
      return {};
  }
}

const gone = (link: string | null = null): Outcome => ({
  state: "STOPPED",
  step: "DOCUMENT_GONE",
  ref: null,
  link,
});

function orderOutcome(id: string, o: { status: string; number: string } | undefined): Outcome {
  if (!o) return gone();
  const link = `purchasing/orders/${id}`;
  const at = (state: OutcomeState, step: OutcomeStep): Outcome => ({
    state,
    step,
    ref: o.number,
    link,
  });
  switch (o.status) {
    case "DRAFT":
      return at("IN_PROGRESS", "ORDER_DRAFT");
    case "PENDING_APPROVAL":
      return at("IN_PROGRESS", "ORDER_AWAITING_APPROVAL");
    case "APPROVED":
      return at("IN_PROGRESS", "ORDER_AWAITING_DELIVERY");
    case "PARTIALLY_RECEIVED":
      return at("IN_PROGRESS", "ORDER_PART_RECEIVED");
    case "RECEIVED":
    case "CLOSED":
      return at("DONE", "ORDER_RECEIVED");
    default:
      return at("STOPPED", "ORDER_CANCELLED");
  }
}

/** Several orders from one proposal: done when all are, stopped when all are, else the least advanced. */
function combine(outcomes: Outcome[], list = "purchasing/orders"): Outcome | null {
  if (outcomes.length === 0) return null;
  if (outcomes.length === 1) return outcomes[0]!;
  if (outcomes.every((o) => o.state === "DONE")) return { ...outcomes[0]!, ref: null, link: null };
  if (outcomes.every((o) => o.state === "STOPPED"))
    return { ...outcomes[0]!, ref: null, link: null };
  const open = outcomes.filter((o) => o.state === "IN_PROGRESS");
  const first = open.sort(
    (a, b) => OUTCOME_STEPS.indexOf(a.step) - OUTCOME_STEPS.indexOf(b.step),
  )[0]!;
  return { ...first, ref: null, link: list };
}

/**
 * The outcome of one proposal, or null when it has none. `today` is the
 * organization's business date (YYYY-MM-DD), for prices that start later.
 */
export function proposalOutcome(
  p: ProposalForOutcome,
  docs: OutcomeDocs,
  today: string,
): Outcome | null {
  if (p.status !== "APPROVED") return null;
  const d = (p.detail ?? {}) as Record<string, unknown>;
  const refs = outcomeRefs(p);
  switch (p.kind) {
    case "PURCHASE_ORDER":
    case "REORDER":
      return combine((refs.orders ?? []).map((id) => orderOutcome(id, docs.orders.get(id))));
    case "PRODUCE":
      return combine(
        (refs.productions ?? []).map((id) => {
          const o = docs.productions.get(id);
          if (!o) return gone();
          const [state, step]: [OutcomeState, OutcomeStep] =
            o.status === "PLANNED"
              ? ["IN_PROGRESS", "PRODUCTION_PLANNED"]
              : o.status === "COMPLETED"
                ? ["DONE", "PRODUCTION_DONE"]
                : ["STOPPED", "PRODUCTION_CANCELLED"];
          return { state, step, ref: o.number, link: `production/${id}` };
        }),
        "production",
      );
    case "TRANSFER": {
      const id = refs.shipments?.[0];
      if (!id) return null;
      const s = docs.shipments.get(id);
      if (!s) return gone();
      const step: Record<string, [OutcomeState, OutcomeStep]> = {
        DRAFT: ["IN_PROGRESS", "SHIPMENT_NOT_DISPATCHED"],
        IN_TRANSIT: ["IN_PROGRESS", "SHIPMENT_IN_TRANSIT"],
        RECEIVED: ["DONE", "SHIPMENT_RECEIVED"],
      };
      const [state, st] = step[s.status] ?? ["STOPPED", "SHIPMENT_CANCELLED"];
      return { state, step: st, ref: s.number, link: `inventory/shipments/${id}` };
    }
    case "RELABEL": {
      const id = refs.labels?.[0];
      if (!id) return null;
      const l = docs.labels.get(id);
      if (!l) return gone();
      const [state, st]: [OutcomeState, OutcomeStep] =
        l.status === "PENDING_REVIEW"
          ? ["IN_PROGRESS", "LABEL_IN_REVIEW"]
          : // A label later superseded by a newer one was approved first.
            l.status === "APPROVED" || l.status === "SUPERSEDED"
            ? ["DONE", "LABEL_APPROVED"]
            : ["STOPPED", "LABEL_REJECTED"];
      return { state, step: st, ref: String(l.labelNo), link: `recipes/labels/${id}` };
    }
    case "RECIPE_CHANGE": {
      const id = refs.versions?.[0];
      if (!id) return null;
      const v = docs.versions.get(id);
      if (!v) return gone();
      const link = `recipes/${v.recipeId}`;
      if (v.status === "DRAFT")
        return { state: "IN_PROGRESS", step: "RECIPE_DRAFT", ref: null, link };
      // Active now, or active once and since replaced by a newer version.
      if (v.status === "ACTIVE" || v.activatedAt)
        return { state: "DONE", step: "RECIPE_ACTIVE", ref: null, link };
      return { state: "STOPPED", step: "RECIPE_DISCARDED", ref: null, link };
    }
    case "PRICE_CHANGE": {
      const from = typeof d.effectiveFrom === "string" ? d.effectiveFrom.slice(0, 10) : null;
      if (!from || !p.entityId) return null;
      return {
        state: from <= today ? "DONE" : "IN_PROGRESS",
        step: from <= today ? "PRICE_IN_EFFECT" : "PRICE_SCHEDULED",
        ref: from,
        link: `recipes/${p.entityId}`,
      };
    }
    case "HOLD_TILL": {
      const id = refs.shifts?.[0];
      if (!id) return null;
      const s = docs.shifts.get(id);
      if (!s) return gone();
      return s.status === "CLOSED"
        ? { state: "DONE", step: "TILL_CLOSED", ref: s.number, link: `pos/shifts/${id}` }
        : { state: "IN_PROGRESS", step: "TILL_HELD", ref: s.number, link: `pos/shifts/${id}` };
    }
    case "RAISE_NC": {
      const id = refs.ncs?.[0];
      if (!id) return null;
      const n = docs.ncs.get(id);
      if (!n) return gone();
      const link = `food-safety/non-conformances/${id}`;
      return n.status === "CLOSED"
        ? { state: "DONE", step: "NC_CLOSED", ref: n.number, link }
        : { state: "IN_PROGRESS", step: "NC_OPEN", ref: n.number, link };
    }
    case "WIN_BACK_CAMPAIGN": {
      const id = refs.campaigns?.[0];
      if (!id) return null;
      const c = docs.campaigns.get(id);
      if (!c) return gone();
      const step: Record<string, [OutcomeState, OutcomeStep]> = {
        DRAFT: ["IN_PROGRESS", "CAMPAIGN_DRAFT"],
        SCHEDULED: ["IN_PROGRESS", "CAMPAIGN_SCHEDULED"],
        SENDING: ["IN_PROGRESS", "CAMPAIGN_SCHEDULED"],
        SENT: ["DONE", "CAMPAIGN_SENT"],
      };
      const [state, st] = step[c.status] ?? ["STOPPED", "CAMPAIGN_CANCELLED"];
      return { state, step: st, ref: null, link: `pos/customers/campaigns/${id}` };
    }
    case "SUPPLIER_SWITCH":
      return d.preferredSet && p.entityId
        ? {
            state: "DONE",
            step: "SUPPLIER_PREFERRED",
            ref: null,
            link: `catalog/products/${p.entityId}`,
          }
        : null;
    case "CREDIT_REQUEST": {
      const id = refs.invoices?.[0];
      if (!id) return null;
      const i = docs.invoices.get(id);
      if (!i) return gone();
      const link = `purchasing/invoices/${id}`;
      const [state, st]: [OutcomeState, OutcomeStep] =
        i.status === "POSTED"
          ? ["DONE", "INVOICE_POSTED"]
          : i.status === "DRAFT"
            ? ["IN_PROGRESS", "INVOICE_DRAFT"]
            : ["STOPPED", "INVOICE_CANCELLED"];
      return { state, step: st, ref: i.number, link };
    }
    default:
      return null;
  }
}

/** Per agent: how approved proposals with an outcome ended up. */
export function outcomeTally(outcomes: ReadonlyArray<Outcome | null>) {
  const t = { done: 0, inProgress: 0, stopped: 0 };
  for (const o of outcomes) {
    if (!o) continue;
    if (o.state === "DONE") t.done += 1;
    else if (o.state === "IN_PROGRESS") t.inProgress += 1;
    else t.stopped += 1;
  }
  return t;
}

/**
 * When an outcome still in progress counts as stuck (ADR-249): days since
 * the approval, per step. Steps that wait on a date or a send (a price that
 * starts later, a campaign scheduled) are never stuck; deliveries and
 * investigations get longer.
 */
export const STUCK_AFTER_DAYS: Partial<Record<OutcomeStep, number>> = {
  ORDER_DRAFT: 7,
  ORDER_AWAITING_APPROVAL: 7,
  ORDER_AWAITING_DELIVERY: 14,
  ORDER_PART_RECEIVED: 14,
  SHIPMENT_NOT_DISPATCHED: 7,
  // A day's batches are made within days (ADR-287).
  PRODUCTION_PLANNED: 3,
  SHIPMENT_IN_TRANSIT: 14,
  LABEL_IN_REVIEW: 7,
  RECIPE_DRAFT: 7,
  TILL_HELD: 7,
  NC_OPEN: 14,
  CAMPAIGN_DRAFT: 7,
  INVOICE_DRAFT: 7,
};

/** Whole days an outcome has waited since the approval, or null when it is not stuck. */
export function stuckDays(outcome: Outcome, decidedAt: Date, now: Date): number | null {
  if (outcome.state !== "IN_PROGRESS") return null;
  const limit = STUCK_AFTER_DAYS[outcome.step];
  if (limit === undefined) return null;
  const days = Math.floor((now.getTime() - decidedAt.getTime()) / 86_400_000);
  return days >= limit ? days : null;
}
