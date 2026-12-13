import "server-only";
import { localDay } from "@/modules/hr/attendance-rules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { canSeeAgents, canSeeKind } from "./service";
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
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: "APPROVED",
        decidedAt: { gte: since },
        agent: { kind: { in: [...kinds] } },
      },
      select: { kind: true, detail: true, decidedAt: true, agent: { select: { kind: true } } },
      take: 20_000,
    }),
  );
  const monthOf = (d: Date) => localDay(d, ctx.timeZone).slice(0, 7);
  return {
    months: list.map((month) => {
      const inMonth = rows.filter((r) => r.decidedAt && monthOf(r.decidedAt) === month);
      const byAgent = kinds.flatMap((agent: AgentKindCode) => {
        const lines = tallyValues(
          inMonth.filter((r) => r.agent.kind === agent).map((r) => proposalValue(r.kind, r.detail)),
        );
        return lines.length ? [{ agent, lines }] : [];
      });
      return {
        month,
        byAgent,
        total: tallyValues(inMonth.map((r) => proposalValue(r.kind, r.detail))),
      };
    }),
  };
}
