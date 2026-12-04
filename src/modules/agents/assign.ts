import "server-only";
import { z } from "zod";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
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
    if (to && to !== ctx.userId)
      await notifyInTx(tx, ctx.organizationId, [to], {
        kind: "AGENT_PROPOSAL_ASSIGNED",
        params: { agent: p.agent.kind, title: p.title },
        link: "/agents/inbox?status=OPEN&mine=1",
        dedupeKey: `agent-assigned:${p.id}:${to}:${Date.now()}`,
      });
    return { proposalId: p.id, assignedToUserId: to };
  });
}
