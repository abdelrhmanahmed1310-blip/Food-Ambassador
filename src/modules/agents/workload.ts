import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { readSettings, type AgentKindCode } from "./rules";
import { workloadOf } from "./workload-rules";

/**
 * Who has what (DECISIONS.md ADR-228), for settings managers: the open
 * proposals handed to each teammate (ADR-224), how many are past their
 * reminder hours and the oldest wait, and how many are handed to no one.
 * Snoozed ones (ADR-221) are left out. Null for anyone else.
 */
export async function teamWorkload(ctx: TenantContext, now = new Date()) {
  if (!hasPermission(ctx.grants, "org.settings.manage")) return null;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const [agents, open] = await Promise.all([
      tx.agent.findMany({ where: { organizationId: org }, select: { kind: true, settings: true } }),
      tx.agentProposal.findMany({
        where: {
          organizationId: org,
          status: "OPEN",
          OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
        },
        select: {
          assignedToUserId: true,
          createdAt: true,
          snoozedUntil: true,
          agent: { select: { kind: true } },
        },
      }),
    ]);
    const hours = new Map(
      agents.map((a) => [
        a.kind as AgentKindCode,
        readSettings(a.kind as AgentKindCode, a.settings).escalateAfterHours,
      ]),
    );
    const w = workloadOf(
      open.map((p) => ({ ...p, agentKind: p.agent.kind as AgentKindCode })),
      hours,
      now,
    );
    const users = w.people.length
      ? await tx.user.findMany({
          where: { id: { in: w.people.map((p) => p.userId) } },
          select: { id: true, name: true },
        })
      : [];
    const name = new Map(users.map((u) => [u.id, u.name]));
    return {
      people: w.people.map((p) => ({ ...p, name: name.get(p.userId) ?? "" })),
      unassigned: w.unassigned,
    };
  });
}
