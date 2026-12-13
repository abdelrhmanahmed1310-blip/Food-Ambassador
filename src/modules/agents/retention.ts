import "server-only";
import { recordAudit } from "@/modules/audit/service";
import { withSystemTx } from "@/server/db/transactions";

/** Runs removed per batch, so one organization's clean-up stays short. */
const BATCH = 200;

/** The day `months` months before `now` (same day of month, clamped by Date). */
export function retentionCutoff(now: Date, months: number): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/**
 * Agent history past each organization's chosen period (DECISIONS.md
 * ADR-257), daily, as the system: runs started before the cut-off whose
 * proposals are all decided or closed, with their proposals, notes, dropped
 * lines, investigations and branch explanations. A run with a proposal still
 * open or scheduled is kept. Audit events stay; one is written per
 * organization with what was removed. Organizations without a period keep
 * everything.
 */
export async function purgeOldAgentData(now = new Date()) {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { agentRetentionMonths: { not: null } },
      select: { id: true, agentRetentionMonths: true },
    }),
  );
  let runs = 0;
  let proposals = 0;
  for (const o of orgs) {
    const cutoff = retentionCutoff(now, o.agentRetentionMonths!);
    let orgRuns = 0;
    let orgProposals = 0;
    for (;;) {
      const removed = await withSystemTx(async (tx) => {
        const old = await tx.agentRun.findMany({
          where: {
            organizationId: o.id,
            startedAt: { lt: cutoff },
            proposals: { none: { status: { in: ["OPEN", "SCHEDULED"] } } },
          },
          select: { id: true },
          take: BATCH,
        });
        if (old.length === 0) return { runs: 0, proposals: 0 };
        const runIds = old.map((r) => r.id);
        const where = { organizationId: o.id, runId: { in: runIds } };
        const proposalIds = (await tx.agentProposal.findMany({ where, select: { id: true } })).map(
          (p) => p.id,
        );
        const byProposal = { organizationId: o.id, proposalId: { in: proposalIds } };
        await tx.agentProposalComment.deleteMany({ where: byProposal });
        await tx.agentLineDrop.deleteMany({ where: byProposal });
        await tx.agentProposal.deleteMany({
          where: { organizationId: o.id, id: { in: proposalIds } },
        });
        await tx.agentInvestigation.deleteMany({ where });
        await tx.agentRunBranchExplanation.deleteMany({ where });
        await tx.agentRun.deleteMany({ where: { organizationId: o.id, id: { in: runIds } } });
        return { runs: runIds.length, proposals: proposalIds.length };
      });
      orgRuns += removed.runs;
      orgProposals += removed.proposals;
      if (removed.runs < BATCH) break;
    }
    if (orgRuns)
      await withSystemTx((tx) =>
        recordAudit(
          tx,
          { organizationId: o.id, userId: null },
          {
            action: "agent.history_purged",
            entityType: "organization",
            entityId: o.id,
            changes: {
              before: cutoff.toISOString().slice(0, 10),
              runs: orgRuns,
              proposals: orgProposals,
            },
          },
        ),
      );
    runs += orgRuns;
    proposals += orgProposals;
  }
  return { runs, proposals };
}
