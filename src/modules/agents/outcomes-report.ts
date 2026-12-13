import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { outcomeTally } from "./outcome-rules";
import { outcomesInTx } from "./outcomes";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { canSeeKind } from "./service";

/**
 * Per agent this person may see: how the proposals approved in the last
 * `days` days ended up — done, still in progress, stopped (ADR-245). Only
 * proposals that make a document count.
 */
export async function agentOutcomes(ctx: TenantContext, days = 90, now = new Date()) {
  assertPermission(ctx.grants, "org.settings.manage");
  const since = new Date(now.getTime() - days * 86_400_000);
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  return withTenantTx(ctx.organizationId, async (tx) => {
    const approved = await tx.agentProposal.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: "APPROVED",
        decidedAt: { gte: since },
        agent: { kind: { in: [...kinds] } },
      },
      select: {
        id: true,
        kind: true,
        status: true,
        entityId: true,
        detail: true,
        agent: { select: { kind: true } },
      },
      take: 5000,
    });
    const outcomes = await outcomesInTx(tx, ctx, approved);
    return kinds.map((kind: AgentKindCode) => ({
      kind,
      ...outcomeTally(
        approved.filter((p) => p.agent.kind === kind).map((p) => outcomes.get(p.id) ?? null),
      ),
    }));
  });
}
