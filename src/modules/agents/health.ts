import "server-only";
import { inNotifyHours } from "./notify-hours";
import { hasPermission } from "@/modules/access/authorize";
import { featureOn } from "@/modules/features/access";
import { localDay } from "@/modules/hr/attendance-rules";
import { localDateHour } from "@/modules/jobs/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { resolveTenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { branchRunHours, isBranchAgent } from "./branch-plans";
import { healthIssues, type HealthIssue } from "./health-rules";
import { readSettings, type AgentKindCode } from "./rules";
import { mayRunSeveralTimes } from "./schedule-rules";
import { canRunAgent } from "./service";

/** A branch that runs at its own hour (ADR-208) and something wrong with its runs. */
export type BranchHealth = { branchId: string; code: string; issues: HealthIssue[] };

export type AgentHealthDetail = {
  /** The agent and its organization runs. */
  issues: HealthIssue[];
  /** Branches with their own run hour whose runs have a problem (ADR-211). */
  branches: BranchHealth[];
};

/**
 * Agent health (DECISIONS.md ADR-183): for each switched-on agent of an
 * organization, whether its last two runs failed, whether the person it runs
 * as can still do its work, and whether it ran at its last scheduled slot —
 * every hour of it for agents that run several times a day (ADR-191). The
 * organization runs are checked at the agent's hours; each branch with its
 * own run hour (ADR-208) is checked on its own runs, at its hour in its time
 * zone (ADR-211). A Run now covers every branch, so it counts for each.
 */
export async function agentHealthDetail(
  organizationId: string,
  now = new Date(),
): Promise<Map<AgentKindCode, AgentHealthDetail>> {
  const out = new Map<AgentKindCode, AgentHealthDetail>();
  const org = await withSystemTx((tx) =>
    tx.organization.findUnique({
      where: { id: organizationId },
      select: {
        slug: true,
        status: true,
        timeZone: true,
        disabledFeatures: true,
        billingPlan: { select: { excludedModules: true } },
      },
    }),
  );
  if (!org || org.status !== "ACTIVE" || !featureOn(org, "agents.center")) return out;
  const local = localDateHour(now, org.timeZone);
  const agents = await withTenantTx(organizationId, (tx) =>
    tx.agent.findMany({
      where: { organizationId, enabled: true },
      select: {
        id: true,
        kind: true,
        runAsUserId: true,
        runDays: true,
        runHour: true,
        extraRunHours: true,
        settings: true,
        updatedAt: true,
        runs: {
          // Organization runs only: a branch's own runs are checked with the branch.
          where: { branchId: null },
          orderBy: { startedAt: "desc" },
          take: 2,
          select: { status: true, startedAt: true },
        },
      },
    }),
  );
  for (const a of agents) {
    const kind = a.kind as AgentKindCode;
    const person = a.runAsUserId
      ? await withSystemTx((tx) => resolveTenantContext(tx, a.runAsUserId!, org.slug))
      : null;
    const issues = healthIssues({
      enabled: true,
      noAccess: !person || !canRunAgent(kind, person),
      recent: a.runs.map((r) => r.status),
      lastRunDay: a.runs[0] ? localDay(a.runs[0].startedAt, org.timeZone) : null,
      runDays: a.runDays,
      runHour: a.runHour,
      // Every hour it runs at (ADR-191), for the agents that may run several times.
      extraRunHours: mayRunSeveralTimes(kind) ? a.extraRunHours : [],
      lastRunHour: a.runs[0] ? localDateHour(a.runs[0].startedAt, org.timeZone).hour : null,
      local,
      enabledSince: localDay(a.updatedAt, org.timeZone),
    });
    const branches = isBranchAgent(kind)
      ? await branchHealth(organizationId, a, branchRunHours(readSettings(kind, a.settings)), {
          timeZone: org.timeZone,
          now,
        })
      : [];
    out.set(kind, { issues, branches });
  }
  return out;
}

/** Each branch with its own hour (ADR-208): its last two runs, and whether it ran at its slot. */
async function branchHealth(
  organizationId: string,
  agent: { id: string; runDays: number[]; updatedAt: Date },
  own: Array<{ branchId: string; runHour: number }>,
  at: { timeZone: string; now: Date },
): Promise<BranchHealth[]> {
  if (own.length === 0) return [];
  return withTenantTx(organizationId, async (tx) => {
    const branches = await tx.branch.findMany({
      where: { organizationId, id: { in: own.map((b) => b.branchId) }, archivedAt: null },
      select: { id: true, code: true, timeZone: true },
    });
    // A Run now looks at every branch (ADR-208), so it counts as each branch's run.
    const manual = await tx.agentRun.findFirst({
      where: { organizationId, agentId: agent.id, branchId: null, trigger: "MANUAL" },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    });
    const out: BranchHealth[] = [];
    for (const b of branches) {
      const hour = own.find((o) => o.branchId === b.id)!.runHour;
      const zone = b.timeZone ?? at.timeZone;
      const runs = await tx.agentRun.findMany({
        where: { organizationId, agentId: agent.id, branchId: b.id },
        orderBy: { startedAt: "desc" },
        take: 2,
        select: { status: true, startedAt: true },
      });
      const latest = [runs[0]?.startedAt, manual?.startedAt]
        .filter((d): d is Date => d instanceof Date)
        .sort((x, y) => y.getTime() - x.getTime())[0];
      const issues = healthIssues({
        enabled: true,
        noAccess: false,
        recent: runs.map((r) => r.status),
        lastRunDay: latest ? localDay(latest, zone) : null,
        runDays: agent.runDays,
        runHour: hour,
        local: localDateHour(at.now, zone),
        enabledSince: localDay(agent.updatedAt, zone),
      });
      if (issues.length) out.push({ branchId: b.id, code: b.code, issues });
    }
    return out;
  });
}

/**
 * The issues per agent, its branches' included (ADR-183, ADR-211): what the
 * briefing and the "needs a person" lists show.
 */
export async function agentHealth(
  organizationId: string,
  now = new Date(),
): Promise<Map<AgentKindCode, HealthIssue[]>> {
  const detail = await agentHealthDetail(organizationId, now);
  return new Map(
    [...detail].map(([kind, d]) => [
      kind,
      [...new Set([...d.issues, ...d.branches.flatMap((b) => b.issues)])],
    ]),
  );
}

/**
 * For the job runner, hourly: tell each organization's settings managers
 * about an agent's health issue, once a day per agent and issue.
 */
export async function alertAgentHealth(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", agents: { some: { enabled: true } } },
      select: { id: true, timeZone: true, agentNotifyFromHour: true, agentNotifyUntilHour: true },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    const { date: day, hour } = localDateHour(now, o.timeZone);
    // Outside the organization's notice hours (ADR-225): the next run within them sends.
    if (!inNotifyHours(hour, { from: o.agentNotifyFromHour, until: o.agentNotifyUntilHour }))
      continue;
    const health = await agentHealthDetail(o.id, now);
    // The agent's own issues, then each branch's (ADR-211) under its own key.
    const alerts = [...health].flatMap(([kind, d]) => [
      ...d.issues.map((issue) => ({ kind, issue, branch: null as string | null })),
      ...d.branches.flatMap((b) => b.issues.map((issue) => ({ kind, issue, branch: b.code }))),
    ]);
    for (const { kind, issue, branch } of alerts)
      sent += await withTenantTx(o.id, async (tx) => {
        const users = (await membersWithGrantsInTx(tx, o.id))
          .filter((m) => hasPermission(m.grants, "org.settings.manage"))
          .map((m) => m.userId);
        return notifyInTx(tx, o.id, users, {
          kind: "AGENT_HEALTH",
          params: { agent: kind, issue, ...(branch ? { scope: "branch", branch } : {}) },
          link: "/agents/overview",
          dedupeKey: `agent-health:${kind}:${issue}:${day}${branch ? `:branch:${branch}` : ""}`,
        });
      });
  }
  return { sent };
}
