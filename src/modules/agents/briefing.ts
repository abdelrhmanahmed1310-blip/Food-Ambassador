import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { goLiveStatus } from "./go-live";
import { agentReadiness } from "./readiness";
import { dataGaps } from "./master-data-rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { agentActivity } from "./activity";
import { NOTABLE, tallyActivity } from "./activity-rules";
import { agentsOverview } from "./overview";
import { overdueByAgent } from "./escalate-rules";
import { AGENT_KINDS, readSettings, type AgentKindCode } from "./rules";
import { shareOfLimit } from "./usage-share";
import { canSeeAgents, canSeeKind, listProposals } from "./service";

/**
 * The agents briefing (DECISIONS.md ADR-192): in one call, what a person
 * needs to know about the agents — what waits for them now, what the agents
 * will carry out by themselves and when, which agents have problems, and
 * what happened over the last days — for customers' own agents over MCP and
 * for "Ask your agents". Built from the overview, the inbox and the activity
 * timeline, as the person asking; people are not named.
 */
export async function agentsBriefing(ctx: TenantContext, raw: { days?: number } = {}) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const days = Math.min(Math.max(Math.trunc(raw.days ?? 7), 1), 31);
  const to = businessDate(ctx.timeZone);
  const from = addDays(to, -(days - 1));
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const [overview, open, scheduled, activity] = await Promise.all([
    agentsOverview(ctx),
    listProposals(ctx, { status: "OPEN" }),
    listProposals(ctx, { status: "SCHEDULED" }),
    agentActivity(ctx, { from, to }),
  ]);
  const now = Date.now();
  const hoursSince = (d: Date) => Math.max(0, Math.round((now - d.getTime()) / 3_600_000));
  const waiting = [...open.items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const soon = [...scheduled.items].sort(
    (a, b) => (a.scheduledFor?.getTime() ?? 0) - (b.scheduledFor?.getTime() ?? 0),
  );
  // The backlog (ADR-223): past each agent's reminder hours (ADR-217), snoozed (ADR-221),
  // and closed undecided in the days asked for (ADR-218).
  const settings = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agent.findMany({
      where: { organizationId: ctx.organizationId },
      select: { kind: true, settings: true },
    }),
  );
  const hoursByKind = new Map(
    settings.map((a) => [
      a.kind as AgentKindCode,
      readSettings(a.kind as AgentKindCode, a.settings).escalateAfterHours,
    ]),
  );
  const overdue = overdueByAgent(
    waiting.map((p) => ({
      agentKind: p.agent.kind as AgentKindCode,
      createdAt: p.createdAt,
      snoozedUntil: p.snoozedUntil,
    })),
    hoursByKind,
    new Date(now),
  );
  const closed = activity.events.filter((e) => e.type === "EXPIRED");
  const closedByAgent = kinds.flatMap((k) => {
    const count = closed.filter((e) => e.kind === k).length;
    return count ? [{ agent: k, count }] : [];
  });
  // For a person who works in some branches only (ADR-212): which ones, by code.
  const yourBranches = overview.reachBranchIds
    ? await withTenantTx(ctx.organizationId, (tx) =>
        tx.branch.findMany({
          where: { organizationId: ctx.organizationId, id: { in: overview.reachBranchIds! } },
          orderBy: { code: "asc" },
          select: { code: true },
        }),
      )
    : null;
  // What still keeps agents from their work (ADR-248), for settings managers: switched-on
  // agents that are not ready (ADR-243), and the catalog gaps from the master data agent's
  // latest run (ADR-246).
  const manager = hasPermission(ctx.grants, "org.settings.manage");
  const setup = manager
    ? (await agentReadiness(ctx))
        .filter((a) => a.enabled && !a.ready)
        .map((a) => ({
          agent: a.kind,
          missing: a.checks.filter((c) => c.required && !c.ok).map((c) => c.key),
        }))
    : null;
  const dataQuality =
    manager || canSeeKind(ctx, "MASTER_DATA")
      ? await withTenantTx(ctx.organizationId, (tx) =>
          tx.agentRun.findFirst({
            where: {
              organizationId: ctx.organizationId,
              agent: { kind: "MASTER_DATA" },
              status: "SUCCEEDED",
            },
            orderBy: { startedAt: "desc" },
            select: { startedAt: true, summary: true },
          }),
        )
      : null;
  const gaps = dataQuality ? dataGaps(dataQuality.summary) : null;
  // A new organization's set-up while the go-live agent is on (ADR-288).
  const goLive = await goLiveStatus(ctx);
  return {
    asOf: new Date(now),
    ...(goLive ? { goLive } : {}),
    ...(setup ? { needsSetup: setup } : {}),
    ...(gaps && dataQuality ? { dataQuality: { at: dataQuality.startedAt, ...gaps } } : {}),
    ...(yourBranches ? { yourBranches: yourBranches.map((b) => b.code) } : {}),
    actionsPaused: Boolean(overview.actionsPausedAt),
    needsYou: {
      waiting: waiting.length,
      // The oldest first: they have waited longest.
      oldest: waiting.slice(0, 10).map((p) => ({
        agent: p.agent.kind,
        kind: p.kind,
        title: p.title,
        waitingHours: hoursSince(p.createdAt),
        // The latest note people left on it (ADR-194), without names.
        notes: p.comments.length,
        lastNote: p.comments.at(-1)?.text ?? null,
      })),
      // Past the agent's reminder hours, per agent, longest-waiting first (ADR-223).
      overdue: overdue.reduce((n, a) => n + a.count, 0),
      overdueByAgent: overdue,
      // Handed to this person to decide (ADR-224).
      forYou: waiting.filter((p) => p.assignedToUserId === ctx.userId).length,
      // Snoozed by a person, not counted in waiting (ADR-221).
      snoozed: open.snoozedCount,
      // Closed undecided over the days asked for (ADR-218).
      closedUndecided: closed.length,
      closedByAgent,
    },
    agentWillDo: {
      scheduled: soon.length,
      next: soon.slice(0, 10).map((p) => ({
        agent: p.agent.kind,
        kind: p.kind,
        title: p.title,
        at: p.scheduledFor,
      })),
    },
    // Proposals handed to teammates (ADR-228), for settings managers; people are not named.
    handedOn: overview.workload
      ? {
          people: overview.workload.people.length,
          proposals: overview.workload.people.reduce((n, p) => n + p.count, 0),
          overdue: overview.workload.people.reduce((n, p) => n + p.overdue, 0),
          toNoOne: overview.workload.unassigned,
        }
      : null,
    problems: overview.agents
      .filter((a) => a.enabled && (a.health.length || a.branchHealth.length))
      .map((a) => ({
        agent: a.kind,
        issues: a.health,
        // Branches at their own hour (ADR-211), by code.
        ...(a.branchHealth.length ? { branches: a.branchHealth } : {}),
      })),
    switchedOn: overview.agents
      .filter((a) => a.enabled)
      .map((a) => ({
        agent: a.kind,
        autonomy: a.autonomy,
        lastRun: a.lastRun ? { status: a.lastRun.status, at: a.lastRun.startedAt } : null,
      })),
    // This month's use of the organization's limits (ADR-200, ADR-202): settings managers only.
    limits: overview.usage
      ? {
          aiTokens: overview.usage.aiTokens,
          agentActions: overview.usage.agentActions,
          byAgent: overview.agents
            .filter((a) => a.month && (a.month.aiTokens > 0 || a.month.acted > 0))
            .map((a) => ({
              agent: a.kind,
              aiTokens: a.month!.aiTokens,
              aiTokensPercent: shareOfLimit(a.month!.aiTokens, overview.usage!.aiTokens.limit),
              actedAlone: a.month!.acted,
              actionsPercent: shareOfLimit(a.month!.acted, overview.usage!.agentActions.limit),
            })),
        }
      : null,
    lastDays: {
      from,
      to,
      byAgent: tallyActivity(activity.events, kinds),
      notable: activity.events
        .filter((e) => NOTABLE.has(e.type))
        .slice(0, 15)
        .map((e) => ({
          at: e.at,
          agent: e.kind,
          event: e.type,
          title: e.title || null,
          by: e.actorUserId
            ? e.actorUserId === ctx.userId
              ? "you"
              : "a person"
            : e.kind
              ? "the agent"
              : null,
          ...e.params,
        })),
      more: activity.truncated,
    },
  };
}
