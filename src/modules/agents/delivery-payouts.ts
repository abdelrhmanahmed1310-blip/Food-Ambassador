import "server-only";
import { Decimal } from "@/lib/decimal";
import { hasPermission } from "@/modules/access/authorize";
import { getDeliveryPayout, listDeliveryPayouts } from "@/modules/delivery/payouts";
import type { TenantContext } from "@/modules/tenancy/context";
import type { NewProposal } from "./replenishment";
import { payoutClaim } from "./payout-claim-rules";
import type { DeliveryPayoutsSettings, Finding } from "./rules";

/**
 * The delivery payouts agent (DECISIONS.md ADR-205), for whoever manages
 * payments: each payout statement imported in the last days (ADR-075) is
 * checked against our delivery orders, and what the platform still owes is
 * proposed as one claim per payout, item by item, with a message ready to
 * send. Nothing is sent and no record changes: the claim goes to the
 * platform through the person who takes it on.
 */

const dec = (v: { toString(): string } | null | undefined) =>
  v === null || v === undefined ? null : new Decimal(v.toString());

export function canRunDeliveryPayouts(ctx: TenantContext) {
  return hasPermission(ctx.grants, "payments.manage");
}

export async function runDeliveryPayouts(
  ctx: TenantContext,
  settings: DeliveryPayoutsSettings,
  count: () => void,
  now = new Date(),
) {
  const since = new Date(now.getTime() - settings.lookbackDays * 86_400_000);
  const minimum = new Decimal(settings.minClaimAmount);
  const payouts = (await listDeliveryPayouts(ctx)).filter((p) => p.createdAt >= since);
  count();
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  let checked = 0;
  for (const summary of payouts) {
    const view = await getDeliveryPayout(ctx, summary.id);
    count();
    checked += 1;
    const p = view.payout;
    const claim = payoutClaim(
      {
        lines: p.lines.map((l) => ({
          match: l.match,
          order: l.externalId,
          gross: new Decimal(l.gross.toString()),
          recordedTotal: dec(l.recordedTotal),
        })),
        unpaid: view.unpaid.map((o) => ({
          order: o.displayCode ?? o.externalId,
          total: new Decimal(o.total.toString()),
        })),
        gross: new Decimal(p.gross.toString()),
        commissionAndFees: new Decimal(p.commission.toString()).plus(p.fees.toString()),
        net: new Decimal(p.net.toString()),
        received: dec(p.receivedAmount),
      },
      // The platform's own agreed rate, else the general one (ADR-207).
      settings.connectorRates.find((r) => r.connectorId === p.connectorId)
        ?.agreedCommissionPercent ?? settings.agreedCommissionPercent,
    );
    if (claim.items.length === 0) continue;
    const base = {
      platform: p.connector.name,
      reference: p.reference,
      from: p.periodFrom.toISOString().slice(0, 10),
      to: p.periodTo.toISOString().slice(0, 10),
      currency: ctx.baseCurrency,
    };
    findings.push({
      severity: "WARNING",
      code: "PAYOUT_OWED",
      params: { ...base, items: claim.items.length, amount: claim.total.toFixed(2) },
      link: `pos/delivery/payouts/${p.id}`,
    });
    if (claim.total.lt(minimum) || claim.total.lte(0)) continue;
    const lines = claim.items.map((i) =>
      i.reason === "MISSING"
        ? `Order ${i.order}: not paid (${i.amount.toFixed(2)})`
        : i.reason === "SHORT"
          ? `Order ${i.order}: paid ${i.paid.toFixed(2)} against ${i.recorded.toFixed(2)} (${i.amount.toFixed(2)} short)`
          : i.reason === "COMMISSION"
            ? `Commission and fees at ${i.rate.toFixed(2)} % against the agreed ${i.agreed.toFixed(2)} % (${i.amount.toFixed(2)} over)`
            : `Received ${i.received.toFixed(2)} against the statement's net ${i.net.toFixed(2)} (${i.amount.toFixed(2)} short)`,
    );
    proposals.push({
      kind: "PAYOUT_CLAIM",
      title: `${p.connector.name} · ${p.reference}`,
      detail: {
        ...base,
        total: claim.total.toFixed(2),
        items: claim.items.map((i) => ({
          reason: i.reason,
          amount: i.amount.toFixed(2),
          ...("order" in i ? { order: i.order } : {}),
        })),
        // Ready to send, in the platform's usual language for statements; a person sends it.
        message: [
          `Payout ${p.reference} (${base.from} to ${base.to}): we are owed ${claim.total.toFixed(2)} ${base.currency}.`,
          ...lines.map((l) => `- ${l}`),
          "Please review and settle these in the next payout.",
        ].join("\n"),
      },
      entityType: "delivery_payout",
      entityId: p.id,
    });
  }
  return {
    summary: { payouts: checked, claims: proposals.length },
    findings,
    proposals,
  };
}
