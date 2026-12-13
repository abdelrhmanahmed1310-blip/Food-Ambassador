import "server-only";
import { toCsv } from "@/lib/csv";
import type { Prisma } from "@/generated/prisma/client";
import { hasPermission } from "@/modules/access/authorize";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import {
  ACTIVITY_HEADERS,
  ACTIVITY_TYPES,
  activityCsvRow,
  activityWindow,
  proposalEvents,
  sortActivity,
  type ActivityEvent,
  type ActivityType,
} from "./activity-rules";
import { reachBranchIdsInTx, runReachWhere } from "./reach";
import { runForReach } from "./reach-rules";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { canSeeAgents, canSeeKind, visibleProposalsInTx } from "./service";

/**
 * The agent activity timeline (DECISIONS.md ADR-188): runs, proposals,
 * actions the agents took alone, stops and people's decisions, plus — for
 * settings managers — settings, trust and kill-switch changes. Each person
 * sees runs of the agents they may see and the proposals they could decide,
 * exactly as on the Runs and Inbox pages. A branch filter keeps the
 * proposals for that branch (or its warehouses) and that branch's own runs
 * (ADR-208, ADR-210), and leaves out organization-wide runs and events.
 */

const MAX_EVENTS = 500;
const SETTINGS_ACTIONS: Record<string, ActivityType> = {
  "agent.updated": "SETTINGS_CHANGED",
  "agent.trust_raised": "TRUST_RAISED",
  "agent.trust_lowered": "TRUST_LOWERED",
  "agent.actions_paused": "ACTIONS_PAUSED",
  "agent.actions_resumed": "ACTIONS_RESUMED",
};

export type ActivityFilter = {
  agent?: unknown;
  branch?: unknown;
  type?: unknown;
  from?: unknown;
  to?: unknown;
};

export async function agentActivity(ctx: TenantContext, raw: ActivityFilter = {}) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const org = ctx.organizationId;
  const tz = ctx.timeZone;
  const { from, to } = activityWindow(raw, businessDate(tz));
  const start = zonedInstant(from, "00:00", tz);
  const end = zonedInstant(addDays(to, 1), "00:00", tz);
  const seen = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const agent = seen.find((k) => k === raw.agent) ?? null;
  const type = ACTIVITY_TYPES.find((t) => t === raw.type) ?? null;
  const settingsManager = hasPermission(ctx.grants, "org.settings.manage");
  const window = { gte: start, lt: end };

  const result = await withTenantTx(org, async (tx) => {
    // The branches this person works in (ADR-212); null: all of them.
    const reach = await reachBranchIdsInTx(tx, ctx);
    const branch =
      typeof raw.branch === "string" &&
      /^[0-9a-f-]{36}$/i.test(raw.branch) &&
      (reach === null || reach.includes(raw.branch))
        ? await tx.branch.findFirst({
            where: { organizationId: org, id: raw.branch },
            select: { id: true },
          })
        : null;
    const events: ActivityEvent[] = [];

    // Runs of the agents this person may see. With a branch chosen, only that
    // branch's own runs (ADR-208); organization runs belong to no branch.
    {
      const runs = await tx.agentRun.findMany({
        where: {
          organizationId: org,
          startedAt: window,
          status: { not: "RUNNING" },
          agent: { kind: { in: agent ? [agent] : [...seen] } },
          ...(branch ? { branchId: branch.id } : runReachWhere(reach)),
        },
        orderBy: { startedAt: "desc" },
        take: MAX_EVENTS,
        select: {
          id: true,
          status: true,
          startedAt: true,
          findings: true,
          error: true,
          startedByUserId: true,
          agent: { select: { kind: true } },
          branch: { select: { code: true } },
          proposals: { select: { id: true, branchId: true, warehouseId: true } },
        },
      });
      // A person working in some branches counts only theirs within an organization run (ADR-215).
      const warehouseBranch = new Map(
        reach
          ? (
              await tx.warehouse.findMany({
                where: { organizationId: org },
                select: { id: true, branchId: true },
              })
            ).map((w) => [w.id, w.branchId])
          : [],
      );
      for (const r of runs) {
        const mine = runForReach(
          {
            findings: Array.isArray(r.findings)
              ? (r.findings as Array<{ severity?: string; branchId?: string }>)
              : [],
            summary: {},
            proposals: r.proposals.map((p) => ({
              branchId:
                p.branchId ?? (p.warehouseId ? (warehouseBranch.get(p.warehouseId) ?? null) : null),
            })),
          },
          reach,
        );
        const findings = mine.findings;
        events.push({
          key: `${r.id}:RUN`,
          at: r.startedAt,
          type: r.status === "FAILED" ? "RUN_FAILED" : "RUN",
          kind: r.agent.kind as AgentKindCode,
          title: "",
          actorUserId: r.startedByUserId,
          params: {
            ...(r.status === "FAILED"
              ? { error: (r.error ?? "").slice(0, 200) }
              : {
                  findings: findings.length,
                  critical: findings.filter((f) => f.severity === "CRITICAL").length,
                  proposals: mine.proposals.length,
                }),
            ...(r.branch ? { branch: r.branch.code } : {}),
          },
          link: `agents/runs/${r.id}`,
        });
      }
    }

    // Stops of scheduled actions (ADR-145) and snoozes (ADR-221), from the audit trail.
    const stops = await tx.auditEvent.findMany({
      where: {
        organizationId: org,
        action: {
          in: ["agent.action_stopped", "agent.proposal_snoozed", "agent.proposal_assigned"],
        },
        entityType: "agent_proposal",
        occurredAt: window,
      },
      orderBy: { occurredAt: "desc" },
      take: MAX_EVENTS,
      select: {
        id: true,
        action: true,
        changes: true,
        entityId: true,
        actorUserId: true,
        occurredAt: true,
      },
    });

    // Notes left on proposals (ADR-194).
    const notes = await tx.agentProposalComment.findMany({
      where: { organizationId: org, createdAt: window },
      orderBy: { createdAt: "desc" },
      take: MAX_EVENTS,
      select: { id: true, proposalId: true, userId: true, createdAt: true, text: true },
    });

    // Proposals this person could decide, made, decided, stopped or noted in the window.
    const visible = await visibleProposalsInTx(tx, ctx);
    if (visible.length) {
      const and: Prisma.AgentProposalWhereInput[] = [{ OR: visible }];
      if (agent) and.push({ agent: { kind: agent } });
      if (branch) {
        const whs = await tx.warehouse.findMany({
          where: { organizationId: org, branchId: branch.id },
          select: { id: true },
        });
        and.push({
          OR: [{ branchId: branch.id }, { warehouseId: { in: whs.map((w) => w.id) } }],
        });
      }
      const stoppedIds = [
        ...stops.flatMap((s) => (s.entityId ? [s.entityId] : [])),
        ...notes.map((n) => n.proposalId),
      ];
      const proposals = await tx.agentProposal.findMany({
        where: {
          organizationId: org,
          AND: and,
          OR: [
            { createdAt: window },
            { decidedAt: window },
            { expiredAt: window },
            ...(stoppedIds.length ? [{ id: { in: stoppedIds } }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        take: MAX_EVENTS,
        select: {
          id: true,
          kind: true,
          title: true,
          status: true,
          createdAt: true,
          decidedAt: true,
          decidedByUserId: true,
          actedByAgent: true,
          scheduledFor: true,
          rejectionReason: true,
          expiredAt: true,
          agent: { select: { kind: true } },
        },
      });
      const byId = new Map(proposals.map((p) => [p.id, p]));
      for (const p of proposals)
        events.push(
          ...proposalEvents({ ...p, agentKind: p.agent.kind as AgentKindCode }, start, end),
        );
      for (const n of notes) {
        const p = byId.get(n.proposalId);
        if (!p) continue;
        events.push({
          key: `${n.id}:COMMENTED`,
          at: n.createdAt,
          type: "COMMENTED",
          kind: p.agent.kind as AgentKindCode,
          title: p.title,
          actorUserId: n.userId,
          params: { proposal: p.kind, note: n.text },
          link: `agents/inbox?status=${p.status}`,
        });
      }
      const assigneeIds = [
        ...new Set(
          stops.flatMap((s) => {
            const to = (s.changes as { to?: unknown } | null)?.to;
            return s.action === "agent.proposal_assigned" && typeof to === "string" ? [to] : [];
          }),
        ),
      ];
      const names = new Map(
        (assigneeIds.length
          ? await tx.user.findMany({
              where: { id: { in: assigneeIds } },
              select: { id: true, name: true },
            })
          : []
        ).map((u) => [u.id, u.name]),
      );
      for (const s of stops) {
        const p = s.entityId ? byId.get(s.entityId) : undefined;
        if (!p) continue;
        const snoozed = s.action === "agent.proposal_snoozed";
        const assigned = s.action === "agent.proposal_assigned";
        const changes = s.changes as { until?: unknown; to?: unknown } | null;
        const until = changes?.until;
        const to = typeof changes?.to === "string" ? changes.to : null;
        const type = assigned ? "ASSIGNED" : snoozed ? "SNOOZED" : "STOPPED";
        events.push({
          key: `${s.id}:${type}`,
          at: s.occurredAt,
          type,
          kind: p.agent.kind as AgentKindCode,
          title: p.title,
          actorUserId: s.actorUserId,
          params: {
            proposal: p.kind,
            ...(snoozed && typeof until === "string" ? { until } : {}),
            // Handed to (ADR-224): "you", a name, or "" when taken back.
            ...(assigned
              ? { to: to ? (to === ctx.userId ? "you" : (names.get(to) ?? "")) : "" }
              : {}),
          },
          link: `agents/inbox?status=${p.status}`,
        });
      }
    }

    // Settings, trust and the kill switch: for settings managers, organization-wide.
    if (settingsManager && !branch) {
      const audits = await tx.auditEvent.findMany({
        where: {
          organizationId: org,
          action: { in: Object.keys(SETTINGS_ACTIONS) },
          occurredAt: window,
        },
        orderBy: { occurredAt: "desc" },
        take: MAX_EVENTS,
        select: { id: true, action: true, actorUserId: true, occurredAt: true, changes: true },
      });
      for (const a of audits) {
        const c = (a.changes ?? {}) as Record<string, unknown>;
        const kind = seen.find((k) => k === c.kind) ?? null;
        const evType = SETTINGS_ACTIONS[a.action];
        const orgWide = evType === "ACTIONS_PAUSED" || evType === "ACTIONS_RESUMED";
        if (!orgWide && !kind) continue;
        if (agent && kind !== agent) continue;
        const params: Record<string, string | number> = {};
        if (evType === "SETTINGS_CHANGED") {
          if (typeof c.enabled === "boolean") params.enabled = c.enabled ? "on" : "off";
          if (typeof c.autonomy === "string") params.autonomy = c.autonomy;
        } else if (orgWide) {
          if (typeof c.returnedToInbox === "number") params.returned = c.returnedToInbox;
        } else {
          if (typeof c.from === "string") params.from = c.from;
          if (typeof c.to === "string") params.to = c.to;
        }
        events.push({
          key: `${a.id}:${evType}`,
          at: a.occurredAt,
          type: evType,
          kind,
          title: "",
          actorUserId: a.actorUserId,
          params,
          link: orgWide ? "agents" : "agents/performance",
        });
      }
    }

    const filtered = sortActivity(type ? events.filter((e) => e.type === type) : events);
    const shown = filtered.slice(0, MAX_EVENTS);
    const userIds = [...new Set(shown.flatMap((e) => (e.actorUserId ? [e.actorUserId] : [])))];
    const users = userIds.length
      ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
      : [];
    return {
      events: shown,
      truncated: filtered.length > MAX_EVENTS,
      people: Object.fromEntries(users.map((u) => [u.id, u.name])) as Record<string, string>,
      branchId: branch?.id ?? null,
    };
  });
  return { from, to, agent, type, ...result };
}

/** The same feed as CSV (Excel from the same rows, ADR-089). */
export async function agentActivityCsv(ctx: TenantContext, raw: ActivityFilter = {}) {
  const a = await agentActivity(ctx, raw);
  return toCsv(
    ACTIVITY_HEADERS,
    a.events.map((e) =>
      activityCsvRow(e, e.actorUserId ? (a.people[e.actorUserId] ?? null) : null),
    ),
  );
}

/** Branches to filter the timeline by. */
export async function activityBranches(ctx: TenantContext) {
  if (!canSeeAgents(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const reach = await reachBranchIdsInTx(tx, ctx);
    return tx.branch.findMany({
      // Only the branches this person works in (ADR-212).
      where: { organizationId: ctx.organizationId, ...(reach ? { id: { in: reach } } : {}) },
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true },
      take: 500,
    });
  });
}
