import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { usageSummary } from "@/modules/usage/service";
import { teamWorkload } from "./workload";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { agentHealthDetail } from "./health";
import { agentPerformance } from "./performance";
import { reachBranchIdsInTx, runReachWhere } from "./reach";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { agentControls, canSeeAgents, canSeeKind, listProposals } from "./service";

/**
 * The Agents overview (DECISIONS.md ADR-180): every agent the person may see
 * on one page — on or off, how far it may go, its last run, what waits for
 * this person, and this month's record. Settings managers also see this
 * month's usage against the limits and the agent-days each agent counted.
 * Read through the same services as the other Agents pages.
 */
export async function agentsOverview(ctx: TenantContext) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const manager = hasPermission(ctx.grants, "org.settings.manage");
  const [agents, lastRuns, open, scheduled, perf, controls, usage, health, reach] =
    await Promise.all([
      withTenantTx(ctx.organizationId, (tx) =>
        tx.agent.findMany({
          where: { organizationId: ctx.organizationId, kind: { in: [...kinds] } },
          select: { kind: true, enabled: true, autonomy: true },
        }),
      ),
      withTenantTx(ctx.organizationId, async (tx) => {
        const out = new Map<string, { id: string; status: string; startedAt: Date }>();
        const inReach = runReachWhere(await reachBranchIdsInTx(tx, ctx));
        for (const kind of kinds) {
          const r = await tx.agentRun.findFirst({
            // The latest run within this person's branches (ADR-212).
            where: {
              organizationId: ctx.organizationId,
              agent: { kind },
              ...inReach,
            },
            orderBy: { startedAt: "desc" },
            select: { id: true, status: true, startedAt: true },
          });
          if (r) out.set(kind, r);
        }
        return out;
      }),
      listProposals(ctx, { status: "OPEN" }),
      listProposals(ctx, { status: "SCHEDULED" }),
      agentPerformance(ctx, 1),
      agentControls(ctx),
      manager ? usageSummary(ctx) : Promise.resolve(null),
      agentHealthDetail(ctx.organizationId),
      withTenantTx(ctx.organizationId, (tx) => reachBranchIdsInTx(tx, ctx)),
    ]);
  const waiting = (kind: AgentKindCode) => open.items.filter((p) => p.agent.kind === kind).length;
  const agentDays = (kind: AgentKindCode) =>
    usage?.lines
      .filter((l) => l.metric === "agent.days_on" && l.dimension === kind)
      .reduce((a, l) => a + l.quantity, 0) ?? null;
  // Who has what, for settings managers (ADR-228).
  const workload = await teamWorkload(ctx);
  return {
    workload,
    // The branches this person works in (ADR-212); null: the whole organization.
    reachBranchIds: reach,
    actionsPausedAt: controls.pausedAt,
    waiting: open.items.length,
    scheduled: scheduled.items.length,
    usage: usage
      ? {
          aiTokens: { used: usage.used.aiTokensPerMonth, limit: usage.limits.aiTokensPerMonth },
          agentActions: {
            used: usage.used.agentActionsPerMonth,
            limit: usage.limits.agentActionsPerMonth,
          },
          agentDays: usage.totals["agent.days_on"],
        }
      : null,
    agents: kinds.map((kind) => {
      const a = agents.find((x) => x.kind === kind);
      const month = perf.find((p) => p.kind === kind)?.months.at(-1) ?? null;
      return {
        kind,
        enabled: a?.enabled ?? false,
        autonomy: a?.autonomy ?? "SUGGEST",
        lastRun: lastRuns.get(kind) ?? null,
        waiting: waiting(kind),
        month: month
          ? {
              runs: month.runs,
              failedRuns: month.failedRuns,
              approved: month.approved,
              rejected: month.rejected,
              acted: month.actedByAgent,
              aiTokens: month.aiTokens,
            }
          : null,
        agentDays: agentDays(kind),
        // Failing, without access or not running (ADR-183).
        health: health.get(kind)?.issues ?? [],
        // Branches at their own hour whose runs have a problem (ADR-211).
        // Only the branches this person works in (ADR-212).
        branchHealth: (health.get(kind)?.branches ?? [])
          .filter((b) => reach === null || reach.includes(b.branchId))
          .map((b) => ({ code: b.code, issues: b.issues })),
      };
    }),
  };
}
