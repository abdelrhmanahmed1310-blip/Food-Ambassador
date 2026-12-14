import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { CHANGELOG_ACTIONS, namePeople, peopleIn } from "./changelog-rules";
import { AGENT_KINDS, type AgentKindCode } from "./rules";

/** At most this many entries are returned. */
export const CHANGELOG_LIMIT = 200;

/**
 * How the agents' setup changed over the last `days` days (DECISIONS.md
 * ADR-264), newest first, from the audit log: settings saved, trust raised
 * or lowered, actions and reminders paused or resumed, notice hours, note
 * templates, the agents' week, history kept and purged, value targets. Who
 * made each change by name (a job when no person did), and people in the
 * changes by name instead of their IDs. For settings managers, as the Agents
 * page is.
 */
export async function agentChangelog(
  ctx: TenantContext,
  options: { days?: number; agent?: AgentKindCode } = {},
) {
  assertPermission(ctx.grants, "org.settings.manage");
  const days = Math.min(Math.max(Math.trunc(options.days ?? 30), 1), 90);
  const since = new Date(Date.now() - days * 86_400_000);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const [events, agents] = await Promise.all([
      tx.auditEvent.findMany({
        where: {
          organizationId: ctx.organizationId,
          action: { in: [...CHANGELOG_ACTIONS] },
          occurredAt: { gte: since },
        },
        orderBy: { occurredAt: "desc" },
        take: 1_000,
        select: {
          action: true,
          entityType: true,
          entityId: true,
          actorUserId: true,
          changes: true,
          occurredAt: true,
          requestId: true,
        },
      }),
      tx.agent.findMany({
        where: { organizationId: ctx.organizationId },
        select: { id: true, kind: true },
      }),
    ]);
    const kindOf = new Map(agents.map((a) => [a.id, a.kind as AgentKindCode]));
    const rows = events
      .map((e) => {
        const c = (e.changes ?? {}) as Record<string, unknown>;
        const kind =
          typeof c.kind === "string" && (AGENT_KINDS as readonly string[]).includes(c.kind)
            ? (c.kind as AgentKindCode)
            : e.entityType === "agent" && e.entityId
              ? (kindOf.get(e.entityId) ?? null)
              : null;
        return { e, kind };
      })
      .filter((r) => !options.agent || r.kind === options.agent)
      .slice(0, CHANGELOG_LIMIT);
    const ids = new Set<string>();
    for (const { e } of rows) {
      if (e.actorUserId) ids.add(e.actorUserId);
      for (const id of peopleIn(e.changes)) ids.add(id);
    }
    const users = ids.size
      ? await tx.organizationMembership.findMany({
          where: { organizationId: ctx.organizationId, userId: { in: [...ids] } },
          select: { userId: true, user: { select: { name: true } } },
        })
      : [];
    const names = new Map(users.map((u) => [u.userId, u.user.name]));
    return {
      days,
      entries: rows.map(({ e, kind }) => {
        const { kind: _k, ...changes } = (e.changes ?? {}) as Record<string, unknown>;
        void _k;
        return {
          at: e.occurredAt,
          action: e.action.replace(/^agent\./, ""),
          agent: kind,
          by: e.actorUserId ? (names.get(e.actorUserId) ?? "a former member") : null,
          via: e.requestId?.startsWith("mcp:") ? "MCP" : null,
          changes: namePeople(changes, names),
        };
      }),
    };
  });
}
