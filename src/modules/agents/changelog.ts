import "server-only";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, notFound } from "@/server/errors";
import {
  CHANGELOG_ACTIONS,
  namePeople,
  peopleIn,
  TOP_LEVEL_FIELDS,
  undoPlan,
} from "./changelog-rules";
import { updateAgent } from "./service";
import { AGENT_KINDS, readSettings, type AgentKindCode } from "./rules";

const c = (v: unknown) => (v ?? {}) as Record<string, unknown>;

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
          id: true,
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
          id: e.id,
          at: e.occurredAt,
          action: e.action.replace(/^agent\./, ""),
          agent: kind,
          by: e.actorUserId ? (names.get(e.actorUserId) ?? "a former member") : null,
          via: e.requestId?.startsWith("mcp:") ? "MCP" : null,
          changes: namePeople(changes, names),
          undid: typeof c(e.changes).undoOf === "string",
          // A save with its field list can be undone (ADR-266).
          undoable:
            e.action === "agent.updated" &&
            kind !== null &&
            !!c(e.changes).changed &&
            Object.keys(c(e.changes).changed as object).length > 0,
        };
      }),
    };
  });
}

/**
 * Undo one saved change of an agent's setup (DECISIONS.md ADR-266): each
 * field that save changed goes back to its earlier value, as a new save
 * through updateAgent with all its checks, recorded as undoing that change.
 * Refused when any of those fields was changed again since. Settings
 * managers only.
 */
export async function undoAgentChange(ctx: TenantContext, eventId: string) {
  assertPermission(ctx.grants, "org.settings.manage");
  const event = await withTenantTx(ctx.organizationId, (tx) =>
    tx.auditEvent.findFirst({
      where: { organizationId: ctx.organizationId, id: eventId, action: "agent.updated" },
      select: { entityId: true, changes: true },
    }),
  );
  const changes = c(event?.changes);
  const changed = changes.changed as Record<string, { from: unknown; to: unknown }> | undefined;
  if (!event?.entityId || !changed || !Object.keys(changed).length) throw notFound("Change");
  const agent = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agent.findFirst({
      where: { organizationId: ctx.organizationId, id: event.entityId! },
      select: {
        kind: true,
        enabled: true,
        autonomy: true,
        runHour: true,
        runDays: true,
        extraRunHours: true,
        settings: true,
      },
    }),
  );
  if (!agent) throw notFound("Agent");
  const kind = agent.kind as AgentKindCode;
  const settings = readSettings(kind, agent.settings) as Record<string, unknown>;
  const current: Record<string, unknown> = {
    enabled: agent.enabled,
    autonomy: agent.autonomy,
    runHour: agent.runHour,
    runDays: agent.runDays,
    extraRunHours: agent.extraRunHours,
    ...settings,
  };
  const plan = undoPlan(changed, current);
  if (!plan.ok)
    throw businessRuleViolation(
      "AGENT_CHANGED_SINCE",
      `Changed again since: ${plan.changedSince.join(", ")}`,
      { fields: plan.changedSince },
    );
  const next = { ...current, ...plan.restore };
  const top = Object.fromEntries(TOP_LEVEL_FIELDS.map((k) => [k, next[k]]));
  const own = Object.fromEntries(
    Object.entries(next).filter(([k]) => !TOP_LEVEL_FIELDS.includes(k)),
  );
  await updateAgent(ctx, kind, { ...top, settings: own }, { undoOf: eventId });
  return { kind, restored: Object.keys(plan.restore) };
}

/**
 * How many changes to the agents' setup people made in a week of the
 * organization's calendar (ADR-267): from `from` (YYYY-MM-DD) to the day
 * before `until`, in its time zone. Purges by the retention job are left out.
 * For settings managers only; null for anyone else.
 */
export async function setupChangesBetween(ctx: TenantContext, from: string, until: string) {
  if (!hasPermission(ctx.grants, "org.settings.manage")) return null;
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.auditEvent.count({
      where: {
        organizationId: ctx.organizationId,
        action: { in: CHANGELOG_ACTIONS.filter((a) => a !== "agent.history_purged") },
        occurredAt: {
          gte: zonedInstant(from, "00:00", ctx.timeZone),
          lt: zonedInstant(until, "00:00", ctx.timeZone),
        },
      },
    }),
  );
}
