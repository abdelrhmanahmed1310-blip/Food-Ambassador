import "server-only";
import { localDay } from "@/modules/hr/attendance-rules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { reachBranchIdsInTx } from "./reach";
import { canSeeAgents, canSeeKind, warehouseBranchesInTx } from "./service";
import { proposalValue, tallyValues } from "./value-rules";

/** The month before `month` (YYYY-MM). */
function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * What the agents found or saved, month by month (DECISIONS.md ADR-252): the
 * proposals approved (by a person, or carried out by the agent within its
 * limits) in each of the last `months` months of the organization's
 * calendar, per agent the person may see, with the amounts their own records
 * carry. Read only.
 */
export async function agentValue(ctx: TenantContext, months = 6) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const n = Math.min(Math.max(Math.trunc(months), 1), 24);
  const today = businessDate(ctx.timeZone);
  const list = [today.slice(0, 7)];
  while (list.length < n) list.unshift(previousMonth(list[0]!));
  // A day before the first month starts, to be safe across time zones.
  const since = new Date(`${addDays(`${list[0]}-01`, -1)}T00:00:00Z`);
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const { rows, branches, reach } = await withTenantTx(ctx.organizationId, async (tx) => {
    const found = await tx.agentProposal.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: "APPROVED",
        decidedAt: { gte: since },
        agent: { kind: { in: [...kinds] } },
      },
      select: {
        kind: true,
        detail: true,
        decidedAt: true,
        branchId: true,
        warehouseId: true,
        agent: { select: { kind: true } },
      },
      take: 20_000,
    });
    // Each proposal's branch (ADR-258): its own, or its warehouse's; none for organization-wide ones.
    const whBranch = await warehouseBranchesInTx(tx, ctx.organizationId, [
      ...new Set(found.flatMap((r) => (r.warehouseId ? [r.warehouseId] : []))),
    ]);
    const withBranch = found.map((r) => ({
      ...r,
      branch: r.branchId ?? (r.warehouseId ? (whBranch.get(r.warehouseId) ?? null) : null),
    }));
    return {
      rows: withBranch,
      reach: await reachBranchIdsInTx(tx, ctx),
      branches: await tx.branch.findMany({
        where: { organizationId: ctx.organizationId },
        select: { id: true, code: true },
      }),
    };
  });
  // A person who works in some branches sees those branches' figures only (ADR-258).
  const visible =
    reach === null ? rows : rows.filter((r) => r.branch !== null && reach.includes(r.branch));
  const codeOf = new Map(branches.map((b) => [b.id, b.code]));
  const monthOf = (d: Date) => localDay(d, ctx.timeZone).slice(0, 7);
  return {
    months: list.map((month) => {
      const inMonth = visible.filter((r) => r.decidedAt && monthOf(r.decidedAt) === month);
      // Per branch, by code; organization-wide proposals (no branch) last, as branch null.
      const branchIds = [...new Set(inMonth.map((r) => r.branch))].sort((a, b) =>
        a === null ? 1 : b === null ? -1 : (codeOf.get(a) ?? "").localeCompare(codeOf.get(b) ?? ""),
      );
      const byBranch = branchIds.map((id) => ({
        branchId: id,
        branch: id ? (codeOf.get(id) ?? null) : null,
        lines: tallyValues(
          inMonth.filter((r) => r.branch === id).map((r) => proposalValue(r.kind, r.detail)),
        ),
      }));
      const byAgent = kinds.flatMap((agent: AgentKindCode) => {
        const lines = tallyValues(
          inMonth.filter((r) => r.agent.kind === agent).map((r) => proposalValue(r.kind, r.detail)),
        );
        return lines.length ? [{ agent, lines }] : [];
      });
      return {
        month,
        byAgent,
        byBranch,
        total: tallyValues(inMonth.map((r) => proposalValue(r.kind, r.detail))),
      };
    }),
  };
}
