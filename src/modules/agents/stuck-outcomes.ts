import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { featureOn } from "@/modules/features/access";
import { localDateHour } from "@/modules/jobs/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { resolveTenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { inNotifyHours } from "./notify-hours";
import { stuckDays } from "./outcome-rules";
import { outcomesInTx } from "./outcomes";

/** Approvals older than this are no longer followed (ADR-249). */
export const FOLLOW_DAYS = 60;

/**
 * Approved proposals whose document is stuck (DECISIONS.md ADR-249): an
 * order not received two weeks on, a draft recipe or label left a week,
 * a till still held… The person who approved it is told once per step
 * (settings managers when that person is no longer a member), within the
 * organization's notice hours and not while reminders are paused (ADR-225,
 * ADR-236). Nothing is changed.
 */
export async function remindStuckOutcomes(now = new Date()) {
  const since = new Date(now.getTime() - FOLLOW_DAYS * 86_400_000);
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: {
        status: "ACTIVE",
        agentProposals: { some: { status: "APPROVED", decidedAt: { gte: since } } },
      },
      select: {
        id: true,
        slug: true,
        timeZone: true,
        disabledFeatures: true,
        billingPlan: { select: { excludedModules: true } },
        agentNotifyFromHour: true,
        agentNotifyUntilHour: true,
        agentRemindersPausedUntil: true,
      },
    }),
  );
  let stuck = 0;
  for (const o of orgs) {
    if (!featureOn(o, "agents.center")) continue;
    if (o.agentRemindersPausedUntil && o.agentRemindersPausedUntil > now) continue;
    const { hour } = localDateHour(now, o.timeZone);
    if (!inNotifyHours(hour, { from: o.agentNotifyFromHour, until: o.agentNotifyUntilHour }))
      continue;
    const approved = await withTenantTx(o.id, (tx) =>
      tx.agentProposal.findMany({
        where: { organizationId: o.id, status: "APPROVED", decidedAt: { gte: since } },
        select: {
          id: true,
          kind: true,
          status: true,
          title: true,
          entityId: true,
          detail: true,
          decidedAt: true,
          decidedByUserId: true,
        },
        take: 2000,
      }),
    );
    if (approved.length === 0) continue;
    // Outcomes are read as the organization (all its documents), like the job runner.
    const outcomes = await withTenantTx(o.id, (tx) =>
      outcomesInTx(tx, { organizationId: o.id, timeZone: o.timeZone }, approved),
    );
    const managers = await withTenantTx(o.id, async (tx) =>
      (await membersWithGrantsInTx(tx, o.id))
        .filter((m) => hasPermission(m.grants, "org.settings.manage"))
        .map((m) => m.userId),
    );
    for (const p of approved) {
      const outcome = outcomes.get(p.id);
      if (!outcome || !p.decidedAt) continue;
      const days = stuckDays(outcome, p.decidedAt, now);
      if (days === null) continue;
      stuck += 1;
      const decider = p.decidedByUserId
        ? await withSystemTx((tx) => resolveTenantContext(tx, p.decidedByUserId!, o.slug))
        : null;
      const to = decider ? [decider.userId] : managers;
      await withTenantTx(o.id, (tx) =>
        notifyInTx(tx, o.id, to, {
          kind: "AGENT_OUTCOME_STUCK",
          // "none": no document number to show (the message leaves the brackets out).
          params: { title: p.title.slice(0, 120), days, ref: outcome.ref ?? "none" },
          entityType: "agent_proposal",
          entityId: p.id,
          link: outcome.link ? `/${outcome.link}` : "/agents/inbox?status=APPROVED",
          // Once per proposal and step: a later step that sticks is told again.
          dedupeKey: `outcome-stuck:${p.id}:${outcome.step}`,
        }),
      );
    }
  }
  return { stuckOutcomes: stuck };
}
