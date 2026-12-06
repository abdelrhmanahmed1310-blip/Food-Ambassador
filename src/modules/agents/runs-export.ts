import "server-only";
import { toCsv } from "@/lib/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { listRuns } from "./service";

/** At most this many runs in one export, newest first (ADR-238). */
export const MAX_RUNS_EXPORT = 1000;

export const RUNS_HEADERS = [
  "started_at",
  "finished_at",
  "agent",
  "branch",
  "trigger",
  "status",
  "critical_findings",
  "warning_findings",
  "info_findings",
  "proposals",
  "only_your_branches",
  "error",
] as const;

/**
 * The Runs page as a file (DECISIONS.md ADR-238), for audits: the runs this
 * person may see, newest first, with the page's branch filter; findings and
 * proposals counted for their branches as on the page (ADR-214). Excel is
 * made from the same rows (ADR-089).
 */
export async function agentRunsCsv(ctx: TenantContext, raw: { branch?: string } = {}) {
  const runs = await listRuns(ctx, {
    branch: raw.branch,
    limit: MAX_RUNS_EXPORT,
    maxLimit: MAX_RUNS_EXPORT,
  });
  return toCsv(
    RUNS_HEADERS,
    runs.map((r) => [
      r.startedAt.toISOString(),
      r.finishedAt?.toISOString() ?? null,
      r.agent.kind,
      r.branch?.code ?? null,
      r.trigger,
      r.status,
      r.counts.critical,
      r.counts.warning,
      r.counts.info,
      r.counts.proposals,
      r.counts.partial ? "yes" : "no",
      r.error ?? null,
    ]),
  );
}
