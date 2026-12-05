import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { featureOn } from "@/modules/features/access";
import { localDateHour } from "@/modules/jobs/rules";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { escalationStage, waitingSince } from "./escalate-rules";
import { inNotifyHours } from "./notify-hours";
import { readSettings, type AgentKindCode } from "./rules";
import { mayDecide, warehouseBranchesInTx } from "./service";

/**
 * Proposals left waiting (DECISIONS.md ADR-217), hourly: for each agent, the
 * open proposals that have waited longer than its `escalateAfterHours` are
 * brought to the people who could decide them, and after twice that to the
 * settings managers. One in-app notice per agent, stage and day, with the
 * count; nothing is decided or changed.
 */
export async function escalateWaitingProposals(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", agentProposals: { some: { status: "OPEN" } } },
      select: {
        id: true,
        timeZone: true,
        disabledFeatures: true,
        agentNotifyFromHour: true,
        agentNotifyUntilHour: true,
      },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    if (!featureOn(o, "agents.center")) continue;
    const { date: day, hour } = localDateHour(now, o.timeZone);
    // Outside the organization's notice hours (ADR-225): the next run within them sends.
    if (!inNotifyHours(hour, { from: o.agentNotifyFromHour, until: o.agentNotifyUntilHour }))
      continue;
    sent += await withTenantTx(o.id, async (tx) => {
      const agents = await tx.agent.findMany({
        where: { organizationId: o.id },
        select: { id: true, kind: true, settings: true },
      });
      const hours = new Map(
        agents.map((a) => [
          a.id,
          readSettings(a.kind as AgentKindCode, a.settings).escalateAfterHours,
        ]),
      );
      // Each agent's named backup for the second reminder (ADR-229).
      const backupOf = new Map(
        agents.map((a) => [
          a.kind as AgentKindCode,
          readSettings(a.kind as AgentKindCode, a.settings).escalateBackupUserId,
        ]),
      );
      const open = await tx.agentProposal.findMany({
        where: { organizationId: o.id, status: "OPEN" },
        select: {
          id: true,
          agentId: true,
          kind: true,
          branchId: true,
          warehouseId: true,
          createdAt: true,
          snoozedUntil: true,
          assignedToUserId: true,
          agent: { select: { kind: true } },
        },
      });
      const waiting = open.flatMap((p) => {
        const h = hours.get(p.agentId) ?? 0;
        // A snoozed proposal waits from the end of its snooze (ADR-221).
        const stage = escalationStage(h, waitingSince(p.createdAt, p.snoozedUntil), now);
        return stage ? [{ ...p, stage, hours: h }] : [];
      });
      if (waiting.length === 0) return 0;
      const members = await membersWithGrantsInTx(tx, o.id);
      const managers = members
        .filter((m) => hasPermission(m.grants, "org.settings.manage"))
        .map((m) => m.userId);
      const whBranch = await warehouseBranchesInTx(
        tx,
        o.id,
        waiting.flatMap((p) => (p.warehouseId ? [p.warehouseId] : [])),
      );
      let written = 0;
      for (const kind of new Set(waiting.map((p) => p.agent.kind as AgentKindCode)))
        for (const stage of [1, 2] as const) {
          // Stage 1 counts everything past its hours; stage 2 only what waited twice as long.
          const these = waiting.filter((p) => p.agent.kind === kind && p.stage >= stage);
          if (these.length === 0) continue;
          // A proposal handed to a teammate who can still decide it reminds only
          // them (ADR-224); the others remind everyone who could decide them.
          const canDecide = (m: (typeof members)[number], p: (typeof these)[number]) =>
            mayDecide(m.grants, p, whBranch);
          const deciders = members
            .filter((m) =>
              these.some((p) => {
                const assignee = p.assignedToUserId
                  ? members.find((x) => x.userId === p.assignedToUserId)
                  : undefined;
                return assignee && canDecide(assignee, p)
                  ? m.userId === assignee.userId
                  : canDecide(m, p);
              }),
            )
            .map((m) => m.userId);
          // The backup, while an active member who could decide one of them (ADR-229).
          const backup = members.find((m) => m.userId === backupOf.get(kind));
          const second =
            backup && these.some((p) => canDecide(backup, p))
              ? [...new Set([...managers, backup.userId])]
              : managers;
          written += await notifyInTx(tx, o.id, stage === 1 ? deciders : second, {
            kind: "AGENT_PROPOSALS_WAITING",
            params: { agent: kind, count: these.length, hours: these[0].hours * stage, stage },
            link: "/agents/inbox",
            dedupeKey: `agent-waiting:${kind}:${stage}:${day}`,
          });
        }
      return written;
    });
  }
  return { sent };
}
