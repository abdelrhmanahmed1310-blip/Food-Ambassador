import "server-only";
import { z } from "zod";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import { actorOf, recordAudit } from "@/modules/audit/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { canSeeAgents, mayDecide, warehouseBranchesInTx } from "./service";

/** How long a proposal can be snoozed, in days (ADR-221); 0 wakes it. */
export const SNOOZE_DAYS = [1, 3, 7] as const;

/** A snooze until a date may reach at most this many days ahead (ADR-231). */
export const SNOOZE_MAX_DAYS = 30;

const snoozeSchema = z.union([
  z.object({
    // Until the start of a chosen day in the organization's time zone (ADR-231).
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "invalidDate" }),
  }),
  z.object({
    days: z.coerce
      .number()
      .int()
      .refine((d) => d === 0 || (SNOOZE_DAYS as readonly number[]).includes(d), {
        error: "invalidOption",
      }),
  }),
]);

/**
 * When a snooze until `date` ends (ADR-231): the start of that day in the
 * organization's time zone. Only a day after today and at most 30 days ahead.
 */
export function snoozeUntilDate(date: string, today: string, timeZone: string): Date | null {
  if (Number.isNaN(Date.parse(date)) || date <= today || date > addDays(today, SNOOZE_MAX_DAYS))
    return null;
  return zonedInstant(date, "00:00", timeZone);
}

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
  const input = parsed.data;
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
    let until: Date | null;
    if ("until" in input) {
      until = snoozeUntilDate(input.until, businessDate(ctx.timeZone, now), ctx.timeZone);
      if (!until)
        throw businessRuleViolation(
          "SNOOZE_DATE_OUT_OF_RANGE",
          `Choose a day after today, at most ${SNOOZE_MAX_DAYS} days ahead`,
          { field: "until" },
        );
    } else until = input.days ? new Date(now.getTime() + input.days * 86_400_000) : null;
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
