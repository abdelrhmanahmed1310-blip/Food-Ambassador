import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { featureOn } from "@/modules/features/access";
import { localDay } from "@/modules/hr/attendance-rules";
import { localDateHour } from "@/modules/jobs/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { resolveTenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { healthIssues, type HealthIssue } from "./health-rules";
import type { AgentKindCode } from "./rules";
import { mayRunSeveralTimes } from "./schedule-rules";
import { canRunAgent } from "./service";

/**
 * Agent health (DECISIONS.md ADR-183): for each switched-on agent of an
 * organization, whether its last two runs failed, whether the person it runs
 * as can still do its work, and whether it ran at its last scheduled slot —
 * every hour of it for agents that run several times a day (ADR-191).
 */
export async function agentHealth(
  organizationId: string,
  now = new Date(),
): Promise<Map<AgentKindCode, HealthIssue[]>> {
  const out = new Map<AgentKindCode, HealthIssue[]>();
  const org = await withSystemTx((tx) =>
    tx.organization.findUnique({
      where: { id: organizationId },
      select: { slug: true, status: true, timeZone: true, disabledFeatures: true },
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
        updatedAt: true,
        runs: {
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
    out.set(
      kind,
      healthIssues({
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
      }),
    );
  }
  return out;
}

/**
 * For the job runner, hourly: tell each organization's settings managers
 * about an agent's health issue, once a day per agent and issue.
 */
export async function alertAgentHealth(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", agents: { some: { enabled: true } } },
      select: { id: true, timeZone: true },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    const health = await agentHealth(o.id, now);
    const day = localDateHour(now, o.timeZone).date;
    for (const [kind, issues] of health)
      for (const issue of issues)
        sent += await withTenantTx(o.id, async (tx) => {
          const users = (await membersWithGrantsInTx(tx, o.id))
            .filter((m) => hasPermission(m.grants, "org.settings.manage"))
            .map((m) => m.userId);
          return notifyInTx(tx, o.id, users, {
            kind: "AGENT_HEALTH",
            params: { agent: kind, issue },
            link: "/agents/overview",
            dedupeKey: `agent-health:${kind}:${issue}:${day}`,
          });
        });
  }
  return { sent };
}
