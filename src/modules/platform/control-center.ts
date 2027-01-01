import "server-only";
import type { PlatformOperator } from "@/modules/billing/platform";
import { MODULES, isSwitchableModule, moduleEntry } from "@/modules/features/registry";
import { USAGE_METRICS, type UsageMetric } from "@/modules/usage/rules";
import { withSystemTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import { ALERT_KINDS, SECURITY_KINDS, type SecurityKind } from "./security-rules";

/**
 * The operator's Admin Control Center (DECISIONS.md ADR-328): organizations
 * and their activity, usage and AI use, what plans grant and what
 * organizations switched off, and security events. Read-only, across
 * organizations, for the listed and two-factor operator only. It shows
 * counts and names, never an organization's business records.
 */

/** Actions in the audit trail that bear on access and security. */
const SECURITY_AUDIT = [
  "member.role_granted",
  "member.role_revoked",
  "member.removed",
  "role.created",
  "role.updated",
  "invitation.created",
  "invitation.accepted",
  "invitation.revoked",
  "api_client.created",
  "api_client.revoked",
  "oauth_grant.created",
  "oauth_grant.revoked",
  "organization.features_changed",
];

const monthStart = (d: Date, back = 0) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));

export async function controlCenter(
  op: PlatformOperator,
  opts: { kind?: string; now?: Date } = {},
) {
  if (!op) throw forbidden();
  const now = opts.now ?? new Date();
  const thisMonth = monthStart(now);
  const lastMonth = monthStart(now, 1);
  const kind = (SECURITY_KINDS as readonly string[]).includes(opts.kind ?? "")
    ? (opts.kind as SecurityKind)
    : null;
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);

  const data = await withSystemTx(async (tx) => {
    const orgs = await tx.organization.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        createdAt: true,
        disabledFeatures: true,
        billingPlan: {
          select: { code: true, name: true, excludedModules: true, excludedAgents: true },
        },
        _count: { select: { memberships: { where: { status: "ACTIVE" } } } },
      },
      orderBy: { name: "asc" },
    });
    const usage = await tx.usageDaily.groupBy({
      by: ["organizationId", "metric"],
      where: { day: { gte: lastMonth }, metric: { in: [...USAGE_METRICS] } },
      _sum: { quantity: true },
    });
    const usageThis = await tx.usageDaily.groupBy({
      by: ["organizationId", "metric"],
      where: { day: { gte: thisMonth }, metric: { in: [...USAGE_METRICS] } },
      _sum: { quantity: true },
    });
    const lastActivity = await tx.auditEvent.groupBy({
      by: ["organizationId"],
      _max: { occurredAt: true },
    });
    const agentsOn = await tx.agent.groupBy({
      by: ["organizationId"],
      where: { enabled: true },
      _count: { _all: true },
    });
    const events = await tx.securityEvent.findMany({
      where: kind ? { kind } : {},
      orderBy: { occurredAt: "desc" },
      take: 200,
    });
    const weekCounts = await tx.securityEvent.groupBy({
      by: ["kind"],
      where: { occurredAt: { gte: weekAgo } },
      _count: { _all: true },
    });
    const failedDay = await tx.securityEvent.findMany({
      where: { occurredAt: { gte: dayAgo }, kind: { in: ["SIGN_IN_FAILED", "TWO_FACTOR_FAILED"] } },
      select: { email: true, ip: true, userId: true },
    });
    const users = await tx.user.findMany({
      where: {
        id: { in: [...new Set(events.map((e) => e.userId).filter((x): x is string => !!x))] },
      },
      select: { id: true, email: true },
    });
    const audit = await tx.auditEvent.findMany({
      where: { action: { in: SECURITY_AUDIT } },
      orderBy: { occurredAt: "desc" },
      take: 100,
      select: { id: true, organizationId: true, action: true, actorUserId: true, occurredAt: true },
    });
    const actors = await tx.user.findMany({
      where: {
        id: { in: [...new Set(audit.map((a) => a.actorUserId).filter((x): x is string => !!x))] },
      },
      select: { id: true, email: true },
    });
    return {
      orgs,
      usage,
      usageThis,
      lastActivity,
      agentsOn,
      events,
      weekCounts,
      failedDay,
      users,
      audit,
      actors,
    };
  });

  const sum = (rows: typeof data.usage, org: string | null, metric: UsageMetric) =>
    rows
      .filter((r) => (org === null || r.organizationId === org) && r.metric === metric)
      .reduce((a, r) => a + Number(r._sum.quantity ?? 0), 0);
  // Last month: everything since its start less this month.
  const lastOf = (org: string | null, metric: UsageMetric) =>
    sum(data.usage, org, metric) - sum(data.usageThis, org, metric);
  const switchable = MODULES.filter(isSwitchableModule).map((m) => m.key);

  const organizations = data.orgs.map((o) => {
    const tokens =
      sum(data.usageThis, o.id, "ai.input_tokens") + sum(data.usageThis, o.id, "ai.output_tokens");
    return {
      id: o.id,
      name: o.name,
      slug: o.slug,
      status: o.status,
      createdAt: o.createdAt,
      plan: o.billingPlan ? { code: o.billingPlan.code, name: o.billingPlan.name } : null,
      members: o._count.memberships,
      agentsOn: data.agentsOn.find((a) => a.organizationId === o.id)?._count._all ?? 0,
      lastActivity:
        data.lastActivity.find((a) => a.organizationId === o.id)?._max.occurredAt ?? null,
      agentRuns: sum(data.usageThis, o.id, "agent.runs"),
      aiTokens: tokens,
      // What the organization switched off itself, and what its plan leaves out (ADR-327).
      ownModulesOff: switchable.filter((k) => o.disabledFeatures.includes(moduleEntry(k))).length,
      ownFunctionsOff: o.disabledFeatures.filter((e) => !e.startsWith("module:")).length,
      planModulesOut: o.billingPlan?.excludedModules.length ?? 0,
      planAgentsOut: o.billingPlan?.excludedAgents.length ?? 0,
    };
  });

  const usage = USAGE_METRICS.map((metric) => ({
    metric,
    thisMonth: sum(data.usageThis, null, metric),
    lastMonth: lastOf(null, metric),
  }));
  const topAi = [...organizations]
    .filter((o) => o.aiTokens > 0)
    .sort((a, b) => b.aiTokens - a.aiTokens)
    .slice(0, 10);

  // Repeated failures in the last day, by address or network address.
  const group = (key: (e: (typeof data.failedDay)[number]) => string | null) => {
    const m = new Map<string, number>();
    for (const e of data.failedDay) {
      const k = key(e);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()]
      .filter(([, n]) => n >= 3)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
  };
  const email = (id: string | null) =>
    id ? (data.users.find((u) => u.id === id)?.email ?? null) : null;
  const orgName = (id: string) => data.orgs.find((o) => o.id === id)?.name ?? "—";

  return {
    now,
    thisMonth,
    organizations,
    totals: {
      organizations: organizations.length,
      active: organizations.filter((o) => o.status === "ACTIVE").length,
      members: organizations.reduce((a, o) => a + o.members, 0),
      activeThisMonth: organizations.filter((o) => o.lastActivity && o.lastActivity >= thisMonth)
        .length,
    },
    usage,
    topAi,
    security: {
      kind,
      week: SECURITY_KINDS.map((k) => ({
        kind: k,
        count: data.weekCounts.find((w) => w.kind === k)?._count._all ?? 0,
        alert: ALERT_KINDS.includes(k),
      })),
      repeatedByEmail: group((e) => e.email ?? email(e.userId)),
      repeatedByIp: group((e) => e.ip),
      events: data.events.map((e) => ({
        id: e.id,
        kind: e.kind as SecurityKind,
        alert: ALERT_KINDS.includes(e.kind as SecurityKind),
        who: email(e.userId) ?? e.email,
        ip: e.ip,
        userAgent: e.userAgent,
        occurredAt: e.occurredAt,
      })),
      audit: data.audit.map((a) => ({
        id: a.id,
        organization: orgName(a.organizationId),
        action: a.action,
        actor: a.actorUserId
          ? (data.actors.find((u) => u.id === a.actorUserId)?.email ?? null)
          : null,
        occurredAt: a.occurredAt,
      })),
    },
  };
}
