import "server-only";
import { toCsv } from "@/lib/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { agentPerformance } from "./performance";
import { approvalPercent, withinHoursPercent } from "./performance-rules";

/**
 * Agent performance as a CSV (DECISIONS.md ADR-170): one row per agent the
 * person may see and month, with the same figures as the Performance page,
 * counted from the records. Excel is made from the same rows (ADR-089).
 */

export const PERFORMANCE_HEADERS = [
  "agent",
  "month",
  "runs",
  "failed_runs",
  "critical_findings",
  "warning_findings",
  "info_findings",
  "proposals",
  "approved",
  "rejected",
  "approval_percent",
  "superseded",
  "expired",
  "open",
  "acted_by_agent",
  "stopped",
  "follow_ups_taken",
  "median_decision_hours",
  "decided_within_reminder_percent",
  "ai_tokens",
] as const;

export async function agentPerformanceCsv(ctx: TenantContext, months = 12) {
  const agents = await agentPerformance(ctx, Math.min(Math.max(months, 1), 12));
  const rows = agents.flatMap((a) =>
    a.months.map((m) => [
      a.kind,
      m.month,
      m.runs,
      m.failedRuns,
      m.findings.CRITICAL,
      m.findings.WARNING,
      m.findings.INFO,
      m.proposals,
      m.approved,
      m.rejected,
      approvalPercent(m.approved, m.rejected),
      m.superseded,
      m.expired,
      m.open,
      m.actedByAgent,
      m.stopped,
      m.followUpsTaken,
      m.medianDecisionHours === null ? null : Number(m.medianDecisionHours.toFixed(1)),
      withinHoursPercent(m.decidedWithinHours, m.decisionsTimed),
      m.aiTokens,
    ]),
  );
  return toCsv(PERFORMANCE_HEADERS, rows);
}
