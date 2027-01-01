import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { attentionItems } from "@/modules/analytics/attention";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { businessDate } from "@/modules/inventory/rules";
import { nextDocumentNumber } from "@/modules/inventory/posting";
import { stage } from "@/modules/recommendations/rules";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden, notFound, validationFailed } from "@/server/errors";
import {
  hubRequestSchema,
  PER_TYPE_LIMIT,
  roleOfPath,
  routeQuestion,
  TOPIC_ROLES,
  type Finding,
  type HubTopic,
} from "./hub-rules";
import { ROLES, type RoleKey } from "./roles";
import { canSeeRole, canSeeRoles } from "./roles-service";
import { canSeeKind } from "./service";

/**
 * Intelligence Hub (DECISIONS.md ADR-325). A request is routed to the roles
 * that cover it; each role reports what the records show in its area — open
 * agent proposals, items needing attention, open recommendations — and the
 * notes people keep for it. No language model writes or infers anything:
 * findings are records or labelled as provided by a person. The result is
 * a draft for one recommendation, which a person writes and someone else
 * approves (ADR-323).
 */

export const canUseHub = canSeeRoles;
const canSeeAll = (ctx: TenantContext) => hasPermission(ctx.grants, "org.settings.manage");

export async function askHub(ctx: TenantContext, raw: unknown) {
  if (!canUseHub(ctx)) throw forbidden();
  const parsed = hubRequestSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { question, topic: chosen, role } = parsed.data;
  const topic: HubTopic = chosen ?? (question ? routeQuestion(question) : "GENERAL");
  const routedBy = role
    ? "ROLE"
    : chosen
      ? "CHOSEN"
      : question && topic !== "GENERAL"
        ? "KEYWORDS"
        : "DEFAULT";
  // Only roles this person can see; a role adds no reach.
  const roles = (role ? [role] : TOPIC_ROLES[topic]).filter((k) => canSeeRole(ctx, k));
  if (!roles.length) throw forbidden();

  const attention = await attentionItems(ctx);
  const org = ctx.organizationId;
  return withTenantTx(org, async (tx) => {
    const [settings, proposals, recs, notes] = await Promise.all([
      tx.agentRoleSetting.findMany({ where: { organizationId: org, roleKey: { in: [...roles] } } }),
      tx.agentProposal.findMany({
        where: { organizationId: org, status: "OPEN" },
        select: { id: true, title: true, agent: { select: { kind: true } } },
        orderBy: { createdAt: "desc" },
        take: 500,
      }),
      tx.recommendation.findMany({
        where: {
          organizationId: org,
          OR: [
            { approvalStatus: "PENDING" },
            {
              approvalStatus: "APPROVED",
              implementationStatus: { in: ["NOT_STARTED", "IN_PROGRESS"] },
            },
            { implementationStatus: "DONE", effectiveness: "PENDING" },
          ],
        },
        orderBy: { dueOn: "asc" },
        take: 300,
      }),
      tx.agentRoleNote.findMany({
        where: { organizationId: org, roleKey: { in: [...roles] }, archivedAt: null },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
    ]);

    const steps = roles.map((key: RoleKey, position) => {
      const s = settings.find((x) => x.roleKey === key);
      if (s && !s.enabled)
        return { key, position, status: "PAUSED" as const, findings: [] as Finding[] };
      const role = ROLES[key];
      const agents = role.agents.filter((k) => canSeeKind(ctx, k));
      const findings: Finding[] = [
        ...proposals
          .filter((p) => (agents as string[]).includes(p.agent.kind))
          .slice(0, PER_TYPE_LIMIT)
          .map((p) => ({
            type: "PROPOSAL" as const,
            basis: "RECORD" as const,
            agent: p.agent.kind,
            title: p.title,
            id: p.id,
          })),
        ...attention
          .filter((a) => roleOfPath(a.href) === key)
          .slice(0, PER_TYPE_LIMIT)
          .map((a) => ({
            type: "ATTENTION" as const,
            basis: "RECORD" as const,
            key: a.key,
            count: a.count,
            href: a.href,
          })),
        ...recs
          .filter(
            (r) =>
              r.ownerRole === key ||
              (r.ownerAgent !== null && (role.agents as string[]).includes(r.ownerAgent)),
          )
          .slice(0, PER_TYPE_LIMIT)
          .map((r) => ({
            type: "RECOMMENDATION" as const,
            basis: "RECORD" as const,
            id: r.id,
            number: r.number,
            issue: r.issue,
            stage: stage(r),
          })),
        ...notes
          .filter((n) => n.roleKey === key)
          .slice(0, PER_TYPE_LIMIT)
          .map((n) => ({ type: "NOTE" as const, basis: "PROVIDED" as const, body: n.body })),
      ];
      // Notes alone are not findings in the records.
      const status = findings.some((f) => f.basis === "RECORD")
        ? ("FOUND" as const)
        : ("NOTHING" as const);
      return { key, position, status, findings };
    });
    const lead = steps.find((s) => s.status === "FOUND")?.key ?? null;

    const year = Number(businessDate(ctx.timeZone).slice(0, 4));
    const number = await nextDocumentNumber(tx, org, "HUB", year);
    const request = await tx.hubRequest.create({
      data: {
        organizationId: org,
        number,
        topic,
        question: question ?? null,
        routedBy,
        roles: [...roles],
        leadRole: lead,
        createdByUserId: ctx.userId,
      },
    });
    await tx.hubStep.createMany({
      data: steps.map((s) => ({
        organizationId: org,
        requestId: request.id,
        roleKey: s.key,
        position: s.position,
        status: s.status,
        findings: s.findings,
      })),
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "hub.asked",
      entityType: "hub_request",
      entityId: request.id,
      changes: { number, topic, routedBy, roles, lead },
    });
    return { id: request.id, number };
  });
}

export async function listHubRequests(ctx: TenantContext, role?: RoleKey) {
  if (!canUseHub(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.hubRequest.findMany({
      where: {
        organizationId: ctx.organizationId,
        ...(canSeeAll(ctx) ? {} : { createdByUserId: ctx.userId }),
        // A role's conversation: the requests it took part in (ADR-326).
        ...(role ? { roles: { has: role } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        number: true,
        topic: true,
        question: true,
        leadRole: true,
        routedBy: true,
        createdAt: true,
      },
    }),
  );
}

export async function getHubRequest(ctx: TenantContext, id: string) {
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success || !canUseHub(ctx)) throw notFound("Hub request");
  const org = ctx.organizationId;
  return withTenantTx(org, async (tx) => {
    const request = await tx.hubRequest.findFirst({
      where: { organizationId: org, id: parsed.data },
    });
    if (!request || (request.createdByUserId !== ctx.userId && !canSeeAll(ctx)))
      throw notFound("Hub request");
    const [steps, followUps, earlier] = await Promise.all([
      tx.hubStep.findMany({
        where: { organizationId: org, requestId: request.id },
        orderBy: { position: "asc" },
      }),
      // The recommendations written from this request, and how they went.
      tx.recommendation.findMany({
        where: { organizationId: org, source: "HUB", sourceRef: request.number },
        orderBy: { createdAt: "asc" },
      }),
      // What was tried on this topic before, and whether it worked (verified results feed the next plan).
      tx.hubRequest.findMany({
        where: { organizationId: org, topic: request.topic, createdAt: { lt: request.createdAt } },
        select: { number: true },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    ]);
    const tried = earlier.length
      ? await tx.recommendation.findMany({
          where: {
            organizationId: org,
            source: "HUB",
            sourceRef: { in: earlier.map((e) => e.number) },
            effectiveness: { in: ["EFFECTIVE", "NOT_EFFECTIVE"] },
          },
          orderBy: { verifiedAt: "desc" },
          take: 10,
        })
      : [];
    const brief = (r: (typeof followUps)[number]) => ({
      id: r.id,
      number: r.number,
      issue: r.issue,
      action: r.action,
      stage: stage(r),
      kpiResult: r.kpiResult,
      effectivenessNote: r.effectivenessNote,
    });
    return {
      request,
      steps: steps.map((s) => ({
        roleKey: s.roleKey as RoleKey,
        status: s.status as "FOUND" | "NOTHING" | "PAUSED",
        findings: (s.findings as Finding[]) ?? [],
      })),
      followUps: followUps.map(brief),
      tried: tried.map(brief),
    };
  });
}
