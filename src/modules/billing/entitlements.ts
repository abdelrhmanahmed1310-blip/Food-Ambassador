import "server-only";
import type { AgentKind } from "@/generated/prisma/client";
import { recordAudit } from "@/modules/audit/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation } from "@/server/errors";
import {
  agentIncluded,
  applyLock,
  lockedEntries,
  type PlanEntitlements,
} from "./entitlement-rules";

/**
 * Plan entitlements in force (DECISIONS.md ADR-317). Modules a plan leaves
 * out are switched off on its organizations and remembered as locked, so
 * every existing module check (ADR-137) applies them and a later plan can
 * lift them; agents it leaves out are switched off; member and branch counts
 * are checked when one is added. Nothing is deleted.
 */

const PLAN_SELECT = {
  restrictModules: true,
  modules: true,
  restrictAgents: true,
  agents: true,
  maxMembers: true,
  maxBranches: true,
} as const;

/** Bring an organization's switches in line with its plan (system transaction). */
export async function syncOrganizationEntitlementsInTx(tx: Tx, organizationId: string) {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: {
      disabledFeatures: true,
      planLockedFeatures: true,
      billingPlan: { select: PLAN_SELECT },
    },
  });
  const plan = org.billingPlan;
  const locked = lockedEntries(plan);
  const disabled = applyLock(org.disabledFeatures, org.planLockedFeatures, locked);
  const changed =
    disabled.join() !== [...org.disabledFeatures].sort().join() ||
    locked.join() !== [...org.planLockedFeatures].sort().join();
  if (changed)
    await tx.organization.update({
      where: { id: organizationId },
      data: { disabledFeatures: disabled, planLockedFeatures: locked },
    });
  // Agents the plan leaves out stop (and stop counting towards agent days, ADR-179).
  const stopped = plan?.restrictAgents
    ? await tx.agent.findMany({
        where: { organizationId, enabled: true, kind: { notIn: plan.agents as AgentKind[] } },
        select: { id: true, kind: true },
      })
    : [];
  if (stopped.length)
    await tx.agent.updateMany({
      where: { id: { in: stopped.map((a) => a.id) } },
      data: { enabled: false },
    });
  if (changed || stopped.length)
    await recordAudit(
      tx,
      { organizationId, userId: null },
      {
        action: "organization.plan_entitlements_applied",
        entityType: "organization",
        entityId: organizationId,
        changes: { locked, agentsStopped: stopped.map((a) => a.kind) },
      },
    );
  return { locked, agentsStopped: stopped.map((a) => a.kind) };
}

/** What the organization's plan includes; null when it has no plan or the plan restricts nothing. */
export async function organizationEntitlements(
  organizationId: string,
): Promise<PlanEntitlements | null> {
  const org = await withTenantTx(organizationId, (tx) =>
    tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { billingPlan: { select: PLAN_SELECT } },
    }),
  );
  return org.billingPlan;
}

export async function assertAgentIncluded(ctx: TenantContext, kind: string) {
  if (!agentIncluded(await organizationEntitlements(ctx.organizationId), kind))
    throw businessRuleViolation("AGENT_NOT_IN_PLAN", "This agent is not included in your plan");
}

/** Refused when the plan's member limit is reached (active members and pending invitations). */
export async function assertMemberRoomInTx(tx: Tx, organizationId: string) {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { billingPlan: { select: { maxMembers: true } } },
  });
  const max = org.billingPlan?.maxMembers ?? null;
  if (max === null) return;
  const [members, invited] = await Promise.all([
    tx.organizationMembership.count({ where: { organizationId, status: "ACTIVE" } }),
    tx.invitation.count({
      where: { organizationId, status: "PENDING", expiresAt: { gt: new Date() } },
    }),
  ]);
  if (members + invited >= max)
    throw businessRuleViolation("PLAN_MEMBER_LIMIT", "Your plan's member limit is reached", {
      max,
    });
}

/** Refused when the plan's branch limit is reached (active branches). */
export async function assertBranchRoomInTx(tx: Tx, organizationId: string) {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { billingPlan: { select: { maxBranches: true } } },
  });
  const max = org.billingPlan?.maxBranches ?? null;
  if (max === null) return;
  const branches = await tx.branch.count({ where: { organizationId, archivedAt: null } });
  if (branches >= max)
    throw businessRuleViolation("PLAN_BRANCH_LIMIT", "Your plan's branch limit is reached", {
      max,
    });
}
