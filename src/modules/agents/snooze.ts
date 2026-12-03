import "server-only";
import { z } from "zod";
import { actorOf, recordAudit } from "@/modules/audit/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { canSeeAgents, mayDecide, warehouseBranchesInTx } from "./service";

/** How long a proposal can be snoozed, in days (ADR-221); 0 wakes it. */
export const SNOOZE_DAYS = [1, 3, 7] as const;

const snoozeSchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((d) => d === 0 || (SNOOZE_DAYS as readonly number[]).includes(d), {
      error: "invalidOption",
    }),
});

/**
 * Snooze an open proposal for 1, 3 or 7 days, or wake it with 0 (DECISIONS.md
 * ADR-221). Whoever could decide it may. Until then it is out of the inbox,
 * the briefing and the overview counts, gets no reminders (ADR-217) and is
 * not closed as stale (ADR-218); it can still be decided. Audited.
 */
export async function snoozeProposal(
  ctx: TenantContext,
  proposalId: string,
  raw: unknown,
  now = new Date(),
) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const parsed = snoozeSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { days } = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const p = await tx.agentProposal.findFirst({
      where: { organizationId: ctx.organizationId, id: proposalId },
    });
    if (!p) throw notFound("Proposal");
    const whBranch = await warehouseBranchesInTx(
      tx,
      ctx.organizationId,
      p.warehouseId ? [p.warehouseId] : [],
    );
    if (!mayDecide(ctx.grants, p, whBranch)) throw forbidden();
    if (p.status !== "OPEN")
      throw businessRuleViolation("PROPOSAL_NOT_OPEN", "Only an open proposal can be snoozed");
    const until = days ? new Date(now.getTime() + days * 86_400_000) : null;
    await tx.agentProposal.update({
      where: { id: p.id },
      data: { snoozedUntil: until, snoozedByUserId: until ? ctx.userId : null },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: until ? "agent.proposal_snoozed" : "agent.proposal_woken",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { kind: p.kind, until: until?.toISOString() ?? null },
    });
    return { proposalId: p.id, snoozedUntil: until };
  });
}
