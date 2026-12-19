import "server-only";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import type { Tx } from "@/server/db/transactions";
import {
  outcomeRefs,
  proposalOutcome,
  type Outcome,
  type OutcomeDocs,
  type ProposalForOutcome,
} from "./outcome-rules";

/**
 * What became of approved proposals (DECISIONS.md ADR-245): the documents
 * the approval made or changed are read now, in one query per type, within
 * the organization. Reads only.
 */
export async function outcomesInTx(
  tx: Tx,
  // Only the organization and its time zone: the job runner reads as the organization (ADR-249).
  ctx: Pick<TenantContext, "organizationId" | "timeZone">,
  proposals: ReadonlyArray<ProposalForOutcome & { id: string }>,
): Promise<Map<string, Outcome>> {
  const org = ctx.organizationId;
  const ids = {
    orders: new Set<string>(),
    shipments: new Set<string>(),
    labels: new Set<string>(),
    versions: new Set<string>(),
    shifts: new Set<string>(),
    ncs: new Set<string>(),
    campaigns: new Set<string>(),
    invoices: new Set<string>(),
    productions: new Set<string>(),
  };
  for (const p of proposals) {
    const refs = outcomeRefs(p) as Partial<Record<keyof typeof ids, string[]>>;
    for (const k of Object.keys(ids) as Array<keyof typeof ids>)
      for (const id of refs[k] ?? []) ids[k].add(id);
  }
  const list = (s: Set<string>) => ({ in: [...s] });
  const none = <T>() => Promise.resolve([] as T[]);
  const [orders, shipments, labels, versions, shifts, ncs, campaigns, invoices, productions] =
    await Promise.all([
      ids.orders.size
        ? tx.purchaseOrder.findMany({
            where: { organizationId: org, id: list(ids.orders) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
      ids.shipments.size
        ? tx.stockShipment.findMany({
            where: { organizationId: org, id: list(ids.shipments) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
      ids.labels.size
        ? tx.recipeLabel.findMany({
            where: { organizationId: org, id: list(ids.labels) },
            select: { id: true, status: true, labelNo: true, recipeId: true },
          })
        : none<{ id: string; status: string; labelNo: number; recipeId: string }>(),
      ids.versions.size
        ? tx.recipeVersion.findMany({
            where: { organizationId: org, id: list(ids.versions) },
            select: { id: true, status: true, activatedAt: true, recipeId: true },
          })
        : none<{ id: string; status: string; activatedAt: Date | null; recipeId: string }>(),
      ids.shifts.size
        ? tx.posShift.findMany({
            where: { organizationId: org, id: list(ids.shifts) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
      ids.ncs.size
        ? tx.nonConformance.findMany({
            where: { organizationId: org, id: list(ids.ncs) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
      ids.campaigns.size
        ? tx.campaign.findMany({
            where: { organizationId: org, id: list(ids.campaigns) },
            select: { id: true, status: true },
          })
        : none<{ id: string; status: string }>(),
      ids.invoices.size
        ? tx.supplierInvoice.findMany({
            where: { organizationId: org, id: list(ids.invoices) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
      ids.productions.size
        ? tx.productionOrder.findMany({
            where: { organizationId: org, id: list(ids.productions) },
            select: { id: true, status: true, number: true },
          })
        : none<{ id: string; status: string; number: string }>(),
    ]);
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  const docs: OutcomeDocs = {
    orders: byId(orders),
    shipments: byId(shipments),
    labels: byId(labels),
    versions: byId(versions),
    shifts: byId(shifts),
    ncs: byId(ncs),
    campaigns: byId(campaigns),
    invoices: byId(invoices),
    productions: byId(productions),
  };
  const today = businessDate(ctx.timeZone);
  const out = new Map<string, Outcome>();
  for (const p of proposals) {
    const o = proposalOutcome(p, docs, today);
    if (o) out.set(p.id, o);
  }
  return out;
}
