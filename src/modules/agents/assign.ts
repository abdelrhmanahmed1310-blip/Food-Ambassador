import "server-only";
import { z } from "zod";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { enqueueJobInTx } from "@/modules/jobs/service";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { nextNotifyTime } from "./notify-hours";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { canSeeAgents, mayDecide, warehouseBranchesInTx } from "./service";

const assignSchema = z.object({
  // A teammate's user id; empty to take it back to everyone.
  userId: z
    .union([z.literal(""), z.uuid()])
    .optional()
    .transform((v) => v || null),
});

/**
 * Hand an open proposal to a teammate who could also decide it, or take it
 * back with no one (DECISIONS.md ADR-224). Whoever could decide it may. The
 * teammate gets an in-app notice and finds it under "For me"; reminders
 * (ADR-217) go to them instead of every decider. Nothing else changes: anyone
 * who could decide it still may. Audited.
 */
export async function assignProposal(ctx: TenantContext, proposalId: string, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const parsed = assignSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const to = parsed.data.userId;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const p = await tx.agentProposal.findFirst({
      where: { organizationId: ctx.organizationId, id: proposalId },
      include: { agent: { select: { kind: true } } },
    });
    if (!p) throw notFound("Proposal");
    const whBranch = await warehouseBranchesInTx(
      tx,
      ctx.organizationId,
      p.warehouseId ? [p.warehouseId] : [],
    );
    if (!mayDecide(ctx.grants, p, whBranch)) throw forbidden();
    if (p.status !== "OPEN")
      throw businessRuleViolation("PROPOSAL_NOT_OPEN", "Only an open proposal can be handed on");
    if (to === p.assignedToUserId) return { proposalId: p.id, assignedToUserId: to };
    if (to) {
      // Only to an active member who could decide it.
      const member = (await membersWithGrantsInTx(tx, ctx.organizationId)).find(
        (m) => m.userId === to,
      );
      if (!member || !mayDecide(member.grants, p, whBranch))
        throw businessRuleViolation(
          "ASSIGNEE_CANNOT_DECIDE",
          "That person can't decide this proposal",
        );
    }
    await tx.agentProposal.update({
      where: { id: p.id },
      data: {
        assignedToUserId: to,
        assignedByUserId: to ? ctx.userId : null,
        assignedAt: to ? new Date() : null,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.proposal_assigned",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { kind: p.kind, from: p.assignedToUserId, to },
    });
    if (to && to !== ctx.userId) {
      // Within the notice hours now, or waiting for them (ADR-225).
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: ctx.organizationId },
        select: { timeZone: true, agentNotifyFromHour: true, agentNotifyUntilHour: true },
      });
      const now = new Date();
      const at = nextNotifyTime(now, org.timeZone, {
        from: org.agentNotifyFromHour,
        until: org.agentNotifyUntilHour,
      });
      if (at === now) await notifyAssignedInTx(tx, ctx.organizationId, p.id, to);
      else
        await enqueueJobInTx(tx, {
          kind: "agents.notifyAssigned",
          organizationId: ctx.organizationId,
          payload: { organizationId: ctx.organizationId, proposalId: p.id, to },
          runAt: at,
          dedupeKey: `agents.notifyAssigned:${p.id}:${to}:${at.toISOString()}`,
          maxAttempts: 1,
        });
    }
    return { proposalId: p.id, assignedToUserId: to };
  });
}

/** The hand-on notice, if the proposal is still open and still with that person. */
async function notifyAssignedInTx(tx: Tx, organizationId: string, proposalId: string, to: string) {
  const p = await tx.agentProposal.findFirst({
    where: { organizationId, id: proposalId, status: "OPEN", assignedToUserId: to },
    include: { agent: { select: { kind: true } } },
  });
  if (!p) return 0;
  return notifyInTx(tx, organizationId, [to], {
    kind: "AGENT_PROPOSAL_ASSIGNED",
    params: { agent: p.agent.kind, title: p.title },
    // The proposal itself, so it can be decided from the notification (ADR-247).
    entityType: "agent_proposal",
    entityId: p.id,
    link: "/agents/inbox?status=OPEN&mine=1",
    dedupeKey: `agent-assigned:${p.id}:${to}:${p.assignedAt?.toISOString() ?? ""}`,
  });
}

/** A hand-on notice held back to the notice hours (ADR-225), sent by the job runner. */
export async function notifyAssignedLater(payload: Record<string, unknown>) {
  const organizationId = String(payload.organizationId ?? "");
  const proposalId = String(payload.proposalId ?? "");
  const to = String(payload.to ?? "");
  if (!organizationId || !proposalId || !to) return { sent: 0 };
  return {
    sent: await withTenantTx(organizationId, (tx) =>
      notifyAssignedInTx(tx, organizationId, proposalId, to),
    ),
  };
}
