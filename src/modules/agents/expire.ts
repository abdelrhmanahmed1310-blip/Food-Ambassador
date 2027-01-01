import "server-only";
import { featureOn } from "@/modules/features/access";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { expiryCutoff } from "./escalate-rules";
import { readSettings, type AgentKindCode } from "./rules";

/**
 * Stale proposals (DECISIONS.md ADR-218), hourly: an agent's open proposals
 * older than its `expireAfterDays` are closed as EXPIRED, undecided. Nothing
 * is carried out; if the record still needs it, the agent's next run
 * proposes it afresh. Scheduled proposals (ADR-145) are left alone.
 */
export async function expireStaleProposals(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", agentProposals: { some: { status: "OPEN" } } },
      select: {
        id: true,
        disabledFeatures: true,
        billingPlan: { select: { excludedModules: true } },
        agentRemindersPausedUntil: true,
      },
    }),
  );
  let expired = 0;
  for (const o of orgs) {
    if (!featureOn(o, "agents.center")) continue;
    // Paused with the reminders, e.g. through a holiday closure (ADR-236).
    if (o.agentRemindersPausedUntil && o.agentRemindersPausedUntil > now) continue;
    expired += await withTenantTx(o.id, async (tx) => {
      const agents = await tx.agent.findMany({
        where: { organizationId: o.id },
        select: { id: true, kind: true, settings: true },
      });
      let n = 0;
      for (const a of agents) {
        const before = expiryCutoff(
          readSettings(a.kind as AgentKindCode, a.settings).expireAfterDays,
          now,
        );
        if (!before) continue;
        const r = await tx.agentProposal.updateMany({
          where: {
            organizationId: o.id,
            agentId: a.id,
            status: "OPEN",
            createdAt: { lt: before },
            // Snoozed: counted from the end of the snooze (ADR-221).
            OR: [{ snoozedUntil: null }, { snoozedUntil: { lt: before } }],
          },
          data: { status: "EXPIRED", expiredAt: now },
        });
        n += r.count;
      }
      return n;
    });
  }
  return { expired };
}
