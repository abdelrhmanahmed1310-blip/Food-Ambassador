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
 * settings managers (and the agent's backup, ADR-229). Each person gets one
 * in-app notice a day listing every agent's count (ADR-232); nothing is
 * decided or changed.
 */
export async function escalateWaitingProposals(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", agentProposals: { some: { status: "OPEN" } } },
      select: {
        id: true,
        timeZone: true,
        disabledFeatures: true,
        billingPlan: { select: { excludedModules: true } },
        agentNotifyFromHour: true,
        agentNotifyUntilHour: true,
        agentRemindersPausedUntil: true,
      },
    }),
  );
  let sent = 0;
  for (const o of orgs) {
    if (!featureOn(o, "agents.center")) continue;
    // Paused, e.g. through a holiday closure (ADR-236).
    if (o.agentRemindersPausedUntil && o.agentRemindersPausedUntil > now) continue;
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
      // What each person is told about (ADR-232), per agent: how many wait, the
      // highest stage, and how many of them are past twice the hours.
      const told = new Map<
        string,
        Map<AgentKindCode, { stage: 1 | 2; count: number; hours: number; undecided: number }>
      >();
      const tell = (
        users: readonly string[],
        kind: AgentKindCode,
        stage: 1 | 2,
        count: number,
        hours: number,
      ) => {
        for (const u of users) {
          const mine = told.get(u) ?? new Map();
          const before = mine.get(kind);
          mine.set(kind, {
            stage: Math.max(stage, before?.stage ?? 1) as 1 | 2,
            count: Math.max(count, before?.count ?? 0),
            hours: Math.max(hours, before?.hours ?? 0),
            undecided: stage === 2 ? count : (before?.undecided ?? 0),
          });
          told.set(u, mine);
        }
      };
      const canDecide = (m: (typeof members)[number], p: (typeof waiting)[number]) =>
        mayDecide(m.grants, p, whBranch);
      for (const kind of new Set(waiting.map((p) => p.agent.kind as AgentKindCode)))
        for (const stage of [1, 2] as const) {
          // Stage 1 counts everything past its hours; stage 2 only what waited twice as long.
          const these = waiting.filter((p) => p.agent.kind === kind && p.stage >= stage);
          if (these.length === 0) continue;
          // A proposal handed to a teammate who can still decide it reminds only
          // them (ADR-224); the others remind everyone who could decide them.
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
          tell(stage === 1 ? deciders : second, kind, stage, these.length, these[0].hours * stage);
        }
      // One notice per person (ADR-232). Another the same day only when an agent or a
      // stage becomes due that the earlier notice didn't include.
      let written = 0;
      // The agents (and up to which stage) a written notice included (ADR-235).
      const reminded = new Map<AgentKindCode, 1 | 2>();
      for (const [userId, mine] of told) {
        const items = [...mine]
          .map(([agent, v]) => ({ agent, ...v }))
          .sort((a, b) => a.agent.localeCompare(b.agent));
        const signature = items.map((i) => `${i.agent}:${i.stage}`).join(",");
        const n = await notifyInTx(tx, o.id, [userId], {
          kind: "AGENT_PROPOSALS_WAITING_DAILY",
          params: {
            total: items.reduce((n, i) => n + i.count, 0),
            agents: items.length,
            hours: Math.max(...items.map((i) => i.hours)),
            undecided: items.reduce((n, i) => n + i.undecided, 0),
            // Per agent, "KIND:stage:count", for apps and tests reading the notice.
            byAgent: items.map((i) => `${i.agent}:${i.stage}:${i.count}`).join(","),
          },
          link: "/agents/inbox",
          dedupeKey: `agent-waiting:${day}:${signature}`,
        });
        written += n;
        if (n > 0)
          for (const it of items)
            reminded.set(it.agent, Math.max(it.stage, reminded.get(it.agent) ?? 1) as 1 | 2);
      }
      // Each proposal a notice included remembers when, and at which stage (ADR-235).
      for (const stage of [1, 2] as const) {
        const ids = waiting
          .filter((p) => {
            const told = reminded.get(p.agent.kind as AgentKindCode);
            return told !== undefined && Math.min(p.stage, told) === stage;
          })
          .map((p) => p.id);
        if (ids.length)
          await tx.agentProposal.updateMany({
            where: { organizationId: o.id, id: { in: ids } },
            data: { lastRemindedAt: now, lastReminderStage: stage },
          });
      }
      return written;
    });
  }
  return { sent };
}
