import { describe, expect, it } from "vitest";
import {
  outcomeTally,
  proposalOutcome,
  stuckDays,
  type OutcomeDocs,
  type ProposalForOutcome,
} from "./outcome-rules";

const empty = (): OutcomeDocs => ({
  orders: new Map(),
  shipments: new Map(),
  labels: new Map(),
  versions: new Map(),
  shifts: new Map(),
  ncs: new Map(),
  campaigns: new Map(),
  invoices: new Map(),
  productions: new Map(),
});
const approved = (kind: string, detail: object = {}, entityId: string | null = null) =>
  ({ kind, status: "APPROVED", entityId, detail }) as ProposalForOutcome;
const today = "2026-12-13";

describe("proposal outcomes (ADR-245)", () => {
  it("follows a purchase order from approval to receipt", () => {
    const docs = empty();
    const p = approved("PURCHASE_ORDER", {}, "po1");
    docs.orders.set("po1", { status: "PENDING_APPROVAL", number: "PO-1" });
    expect(proposalOutcome(p, docs, today)).toEqual({
      state: "IN_PROGRESS",
      step: "ORDER_AWAITING_APPROVAL",
      ref: "PO-1",
      link: "purchasing/orders/po1",
    });
    docs.orders.set("po1", { status: "RECEIVED", number: "PO-1" });
    expect(proposalOutcome(p, docs, today)).toMatchObject({
      state: "DONE",
      step: "ORDER_RECEIVED",
    });
    docs.orders.set("po1", { status: "CANCELLED", number: "PO-1" });
    expect(proposalOutcome(p, docs, today)).toMatchObject({ state: "STOPPED" });
  });

  it("combines several orders from one reorder proposal", () => {
    const docs = empty();
    const p = approved("REORDER", { createdOrders: ["a", "b"] });
    docs.orders.set("a", { status: "RECEIVED", number: "PO-A" });
    docs.orders.set("b", { status: "APPROVED", number: "PO-B" });
    expect(proposalOutcome(p, docs, today)).toMatchObject({
      state: "IN_PROGRESS",
      step: "ORDER_AWAITING_DELIVERY",
      link: "purchasing/orders",
    });
    docs.orders.set("b", { status: "CLOSED", number: "PO-B" });
    expect(proposalOutcome(p, docs, today)).toMatchObject({ state: "DONE" });
  });

  it("reads shipments, labels, recipe drafts, tills, non-conformances and campaigns", () => {
    const docs = empty();
    docs.shipments.set("s", { status: "DRAFT", number: "SH-1" });
    docs.labels.set("l", { status: "SUPERSEDED", labelNo: 4, recipeId: "r" });
    docs.versions.set("v", { status: "RETIRED", activatedAt: null, recipeId: "r" });
    docs.shifts.set("h", { status: "CLOSED", number: "SHF-1" });
    docs.ncs.set("n", { status: "INVESTIGATING", number: "NC-1" });
    docs.campaigns.set("c", { status: "SENT" });
    expect(proposalOutcome(approved("TRANSFER", { shipmentId: "s" }), docs, today)).toMatchObject({
      state: "IN_PROGRESS",
      step: "SHIPMENT_NOT_DISPATCHED",
      ref: "SH-1",
    });
    expect(proposalOutcome(approved("RELABEL", { labelId: "l" }), docs, today)).toMatchObject({
      state: "DONE",
      step: "LABEL_APPROVED",
    });
    expect(
      proposalOutcome(approved("RECIPE_CHANGE", { draftVersionId: "v" }), docs, today),
    ).toMatchObject({ state: "STOPPED", step: "RECIPE_DISCARDED", link: "recipes/r" });
    expect(proposalOutcome(approved("HOLD_TILL", { shiftId: "h" }), docs, today)).toMatchObject({
      state: "DONE",
      step: "TILL_CLOSED",
    });
    expect(
      proposalOutcome(approved("RAISE_NC", { nonConformanceId: "n" }), docs, today),
    ).toMatchObject({ state: "IN_PROGRESS", step: "NC_OPEN" });
    expect(
      proposalOutcome(approved("WIN_BACK_CAMPAIGN", { campaignId: "c" }), docs, today),
    ).toMatchObject({ state: "DONE", step: "CAMPAIGN_SENT" });
  });

  it("dates a price change against today", () => {
    const later = approved("PRICE_CHANGE", { effectiveFrom: "2026-12-20" }, "dish");
    expect(proposalOutcome(later, empty(), today)).toMatchObject({
      state: "IN_PROGRESS",
      step: "PRICE_SCHEDULED",
      ref: "2026-12-20",
    });
    const now = approved("PRICE_CHANGE", { effectiveFrom: today }, "dish");
    expect(proposalOutcome(now, empty(), today)).toMatchObject({ state: "DONE" });
  });

  it("says a document is gone, and has no outcome when nothing was made or it was rejected", () => {
    expect(
      proposalOutcome(approved("TRANSFER", { shipmentId: "missing" }), empty(), today),
    ).toMatchObject({ state: "STOPPED", step: "DOCUMENT_GONE" });
    expect(proposalOutcome(approved("ROSTER_REVIEW"), empty(), today)).toBeNull();
    expect(proposalOutcome(approved("PAYOUT_CLAIM"), empty(), today)).toBeNull();
    expect(
      proposalOutcome(
        { kind: "TRANSFER", status: "REJECTED", entityId: null, detail: { shipmentId: "s" } },
        empty(),
        today,
      ),
    ).toBeNull();
  });

  it("tallies outcomes", () => {
    const docs = empty();
    docs.ncs.set("n", { status: "CLOSED", number: "NC-1" });
    const done = proposalOutcome(approved("RAISE_NC", { nonConformanceId: "n" }), docs, today);
    const gone = proposalOutcome(approved("RAISE_NC", { nonConformanceId: "x" }), docs, today);
    expect(outcomeTally([done, gone, null])).toEqual({ done: 1, inProgress: 0, stopped: 1 });
  });

  it("counts an outcome as stuck after its step's days, never while waiting on a date (ADR-249)", () => {
    const now = new Date("2026-12-20T10:00:00Z");
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    const draft = { state: "IN_PROGRESS", step: "RECIPE_DRAFT", ref: null, link: null } as const;
    expect(stuckDays(draft, daysAgo(6), now)).toBeNull();
    expect(stuckDays(draft, daysAgo(7), now)).toBe(7);
    const delivery = { ...draft, step: "ORDER_AWAITING_DELIVERY" } as const;
    expect(stuckDays(delivery, daysAgo(10), now)).toBeNull();
    expect(stuckDays(delivery, daysAgo(15), now)).toBe(15);
    expect(stuckDays({ ...draft, step: "PRICE_SCHEDULED" }, daysAgo(30), now)).toBeNull();
    expect(
      stuckDays({ ...draft, state: "DONE", step: "RECIPE_ACTIVE" }, daysAgo(30), now),
    ).toBeNull();
  });
});
