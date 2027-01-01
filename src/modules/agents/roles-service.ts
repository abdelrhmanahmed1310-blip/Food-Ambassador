import "server-only";
import { createHash } from "node:crypto";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { membersWithGrantsInTx } from "@/modules/notifications/service";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { ROLE_KEYS, ROLES, roleNoteSchema, roleSettingsSchema, type RoleKey } from "./roles";
import { canSeeKind } from "./service";

/**
 * Agent roles (DECISIONS.md ADR-324): the 18 department managers over the
 * existing task agents, their areas, approval rules and notes. A role shows a
 * person only what that person may already see.
 */

const isRole = (key: string): key is RoleKey => (ROLE_KEYS as readonly string[]).includes(key);

/**
 * A stable id for a role's documents in one organization (ADR-326): the
 * attachments table keys files by a UUID, and roles are configuration, not rows.
 */
export function roleDocumentId(organizationId: string, key: RoleKey) {
  const h = createHash("sha256").update(`agent-role:${organizationId}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export function roleOfDocumentId(organizationId: string, id: string): RoleKey | null {
  return ROLE_KEYS.find((k) => roleDocumentId(organizationId, k) === id) ?? null;
}

export const canManageRoles = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "org.settings.manage");

export function canSeeRole(ctx: TenantContext, key: RoleKey) {
  if (canManageRoles(ctx)) return true;
  const role = ROLES[key];
  return (
    role.agents.some((k) => canSeeKind(ctx, k)) ||
    role.areas.some((a) => holdsAnyGrant(ctx.grants, a.permission))
  );
}

export const canSeeRoles = (ctx: TenantContext) => ROLE_KEYS.some((k) => canSeeRole(ctx, k));

/** Recommendations a role is responsible for: named directly or through one of its agents. */
const roleRecommendations = (key: RoleKey) => [
  { ownerRole: key },
  ...(ROLES[key].agents.length ? [{ ownerAgent: { in: [...ROLES[key].agents] } }] : []),
];
const OPEN_RECOMMENDATION = {
  OR: [
    { approvalStatus: "PENDING" },
    { approvalStatus: "APPROVED", implementationStatus: { in: ["NOT_STARTED", "IN_PROGRESS"] } },
    { implementationStatus: "DONE", effectiveness: "PENDING" },
  ],
};

export async function listRoles(ctx: TenantContext) {
  const keys = ROLE_KEYS.filter((k) => canSeeRole(ctx, k));
  if (!keys.length) throw forbidden();
  const org = ctx.organizationId;
  const data = await withTenantTx(org, async (tx) => {
    const [settings, agents, waiting, recs, notes] = await Promise.all([
      tx.agentRoleSetting.findMany({ where: { organizationId: org } }),
      tx.agent.findMany({ where: { organizationId: org }, select: { kind: true, enabled: true } }),
      tx.agentProposal.findMany({
        where: { organizationId: org, status: "OPEN" },
        select: { agent: { select: { kind: true } } },
      }),
      tx.recommendation.findMany({
        where: { organizationId: org, ...OPEN_RECOMMENDATION },
        select: { ownerRole: true, ownerAgent: true },
      }),
      tx.agentRoleNote.groupBy({
        by: ["roleKey"],
        where: { organizationId: org, archivedAt: null },
        _count: { _all: true },
      }),
    ]);
    const managerIds = settings.map((s) => s.managerUserId).filter((x): x is string => Boolean(x));
    const users = managerIds.length
      ? await tx.user.findMany({
          where: { id: { in: managerIds } },
          select: { id: true, name: true },
        })
      : [];
    return { settings, agents, waiting, recs, notes, users };
  });
  return keys.map((key) => {
    const role = ROLES[key];
    const s = data.settings.find((x) => x.roleKey === key);
    const visibleAgents = role.agents.filter((k) => canSeeKind(ctx, k));
    return {
      key,
      name: s?.name ?? null,
      enabled: s?.enabled ?? true,
      manager: s?.managerUserId
        ? (data.users.find((u) => u.id === s.managerUserId)?.name ?? null)
        : null,
      agents: visibleAgents.map((kind) => ({
        kind,
        enabled: data.agents.find((a) => a.kind === kind)?.enabled ?? false,
      })),
      agentsTotal: role.agents.length,
      waiting: data.waiting.filter((p) => visibleAgents.includes(p.agent.kind)).length,
      openRecommendations: data.recs.filter(
        (r) =>
          r.ownerRole === key ||
          (r.ownerAgent !== null && (role.agents as string[]).includes(r.ownerAgent)),
      ).length,
      notes: data.notes.find((n) => n.roleKey === key)?._count._all ?? 0,
    };
  });
}

export async function getRole(ctx: TenantContext, rawKey: string) {
  if (!isRole(rawKey) || !canSeeRole(ctx, rawKey)) throw notFound("Agent role");
  const key = rawKey;
  const role = ROLES[key];
  const org = ctx.organizationId;
  const visibleAgents = role.agents.filter((k) => canSeeKind(ctx, k));
  const data = await withTenantTx(org, async (tx) => {
    const [settings, agents, waiting, recs, notes] = await Promise.all([
      tx.agentRoleSetting.findUnique({
        where: { organizationId_roleKey: { organizationId: org, roleKey: key } },
      }),
      tx.agent.findMany({
        where: { organizationId: org, kind: { in: [...visibleAgents] } },
        select: {
          kind: true,
          enabled: true,
          autonomy: true,
          lastRunAt: true,
          runHour: true,
          runDays: true,
          extraRunHours: true,
        },
      }),
      tx.agentProposal.findMany({
        where: { organizationId: org, status: "OPEN", agent: { kind: { in: [...visibleAgents] } } },
        select: { agent: { select: { kind: true } } },
      }),
      tx.recommendation.findMany({
        where: {
          organizationId: org,
          AND: [{ OR: roleRecommendations(key) }, OPEN_RECOMMENDATION],
        },
        orderBy: { dueOn: "asc" },
        take: 50,
      }),
      tx.agentRoleNote.findMany({
        where: { organizationId: org, roleKey: key, archivedAt: null },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);
    const ids = [settings?.managerUserId, ...notes.map((n) => n.createdByUserId)].filter(
      (x): x is string => Boolean(x),
    );
    const users = ids.length
      ? await tx.user.findMany({
          where: { id: { in: [...new Set(ids)] } },
          select: { id: true, name: true },
        })
      : [];
    // The role's tasks: open steps of its open recommendations (ADR-326).
    const tasks = recs.length
      ? await tx.recommendationTask.findMany({
          where: {
            organizationId: org,
            recommendationId: { in: recs.map((r) => r.id) },
            status: "OPEN",
          },
          orderBy: { dueOn: "asc" },
          take: 100,
        })
      : [];
    const taskOwners = tasks.length
      ? await tx.user.findMany({
          where: { id: { in: [...new Set(tasks.map((t) => t.ownerUserId))] } },
          select: { id: true, name: true },
        })
      : [];
    return { settings, agents, waiting, recs, notes, users: [...users, ...taskOwners], tasks };
  });
  const name = (u: string | null | undefined) =>
    u ? (data.users.find((x) => x.id === u)?.name ?? null) : null;
  const manage = canManageRoles(ctx);
  return {
    key,
    name: data.settings?.name ?? null,
    mandate: data.settings?.mandate ?? null,
    enabled: data.settings?.enabled ?? true,
    managerUserId: data.settings?.managerUserId ?? null,
    manager: name(data.settings?.managerUserId),
    agents: visibleAgents.map((kind) => {
      const a = data.agents.find((x) => x.kind === kind);
      return {
        kind,
        enabled: a?.enabled ?? false,
        autonomy: a?.autonomy ?? "SUGGEST",
        lastRunAt: a?.lastRunAt ?? null,
        waiting: data.waiting.filter((p) => p.agent.kind === kind).length,
        // When it runs, in the organization's time zone.
        runHour: a?.runHour ?? null,
        runDays: a?.runDays ?? [],
        extraRunHours: a?.extraRunHours ?? [],
      };
    }),
    hiddenAgents: role.agents.length - visibleAgents.length,
    analysisOnly: role.agents.length === 0,
    areas: role.areas.filter((a) => holdsAnyGrant(ctx.grants, a.permission)),
    hiddenAreas: role.areas.filter((a) => !holdsAnyGrant(ctx.grants, a.permission)).length,
    recommendations: data.recs.map((r) => ({
      id: r.id,
      number: r.number,
      issue: r.issue,
      risk: r.risk,
      dueOn: r.dueOn.toISOString().slice(0, 10),
      approvalStatus: r.approvalStatus,
      implementationStatus: r.implementationStatus,
      effectiveness: r.effectiveness,
    })),
    notes: data.notes.map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: n.createdAt,
      author: name(n.createdByUserId),
      canArchive: manage || n.createdByUserId === ctx.userId,
    })),
    tasks: data.tasks.map((t) => {
      const r = data.recs.find((x) => x.id === t.recommendationId)!;
      return {
        id: t.id,
        title: t.title,
        dueOn: t.dueOn.toISOString().slice(0, 10),
        owner: name(t.ownerUserId),
        mine: t.ownerUserId === ctx.userId,
        recommendation: { id: r.id, number: r.number },
      };
    }),
    documentId: roleDocumentId(org, key),
    can: { manage, note: true },
  };
}

export async function saveRoleSettings(ctx: TenantContext, rawKey: string, raw: unknown) {
  if (!canManageRoles(ctx)) throw forbidden();
  if (!isRole(rawKey)) throw notFound("Agent role");
  const parsed = roleSettingsSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    if (v.managerUserId) {
      const members = await membersWithGrantsInTx(tx, ctx.organizationId);
      if (!members.some((m) => m.userId === v.managerUserId))
        throw businessRuleViolation(
          "OWNER_NOT_MEMBER",
          "Choose an active member of the organization",
          {
            field: "managerUserId",
          },
        );
    }
    const data = {
      name: v.name ?? null,
      mandate: v.mandate ?? null,
      managerUserId: v.managerUserId,
      enabled: v.enabled,
      updatedByUserId: ctx.userId,
    };
    const saved = await tx.agentRoleSetting.upsert({
      where: { organizationId_roleKey: { organizationId: ctx.organizationId, roleKey: rawKey } },
      create: { organizationId: ctx.organizationId, roleKey: rawKey, ...data },
      update: data,
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent_role.updated",
      entityType: "agent_role",
      entityId: saved.id,
      changes: {
        role: rawKey,
        name: data.name,
        enabled: data.enabled,
        managerUserId: data.managerUserId,
      },
    });
  });
}

export async function addRoleNote(ctx: TenantContext, rawKey: string, raw: unknown) {
  if (!isRole(rawKey) || !canSeeRole(ctx, rawKey)) throw notFound("Agent role");
  const parsed = roleNoteSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const n = await tx.agentRoleNote.create({
      data: {
        organizationId: ctx.organizationId,
        roleKey: rawKey,
        body: parsed.data.body,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent_role.note_added",
      entityType: "agent_role_note",
      entityId: n.id,
      changes: { role: rawKey },
    });
  });
}

export async function archiveRoleNote(ctx: TenantContext, noteId: string) {
  const id = uuidSchema.safeParse(noteId);
  if (!id.success) throw notFound("Note");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const n = await tx.agentRoleNote.findFirst({
      where: { organizationId: ctx.organizationId, id: id.data, archivedAt: null },
    });
    if (!n || !isRole(n.roleKey) || !canSeeRole(ctx, n.roleKey)) throw notFound("Note");
    if (n.createdByUserId !== ctx.userId && !canManageRoles(ctx)) throw forbidden();
    await tx.agentRoleNote.update({
      where: { id: n.id },
      data: { archivedAt: new Date(), archivedByUserId: ctx.userId },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent_role.note_archived",
      entityType: "agent_role_note",
      entityId: n.id,
      changes: { role: n.roleKey },
    });
  });
}
