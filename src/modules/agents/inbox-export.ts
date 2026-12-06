import "server-only";
import { toCsv } from "@/lib/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { listProposals } from "./service";

/** At most this many proposals in one export, newest first (ADR-240). */
export const MAX_INBOX_EXPORT = 1000;

export const INBOX_HEADERS = [
  "created_at",
  "agent",
  "kind",
  "title",
  "status",
  "branch",
  "waiting_hours",
  "handed_to",
  "snoozed_until",
  "last_reminded_at",
  "last_reminder_stage",
  "decided_at",
  "rejection_reason",
] as const;

/**
 * The inbox as a file (DECISIONS.md ADR-240): the proposals this person could
 * decide, with the same status and filters as the page (ADR-222), newest
 * first. Excel is made from the same rows (ADR-089).
 */
export async function inboxCsv(
  ctx: TenantContext,
  raw: {
    status?: string;
    snoozed?: boolean;
    agent?: string;
    kind?: string;
    branch?: string;
    mine?: boolean;
  } = {},
  now = new Date(),
) {
  const data = await listProposals(ctx, { ...raw, limit: MAX_INBOX_EXPORT }, now);
  const branchIds = [...new Set(data.items.flatMap((p) => (p.branchId ? [p.branchId] : [])))];
  const codes = new Map(
    branchIds.length
      ? (
          await withTenantTx(ctx.organizationId, (tx) =>
            tx.branch.findMany({
              where: { organizationId: ctx.organizationId, id: { in: branchIds } },
              select: { id: true, code: true },
            }),
          )
        ).map((b) => [b.id, b.code])
      : [],
  );
  return toCsv(
    INBOX_HEADERS,
    data.items.map((p) => [
      p.createdAt.toISOString(),
      p.agent.kind,
      p.kind,
      p.title,
      p.status,
      p.branchId ? (codes.get(p.branchId) ?? null) : null,
      p.status === "OPEN" ? Math.floor((now.getTime() - p.createdAt.getTime()) / 3_600_000) : null,
      p.assignedToUserId
        ? p.assignedToUserId === ctx.userId
          ? "you"
          : (data.assignees[p.assignedToUserId] ?? null)
        : null,
      p.snoozedUntil?.toISOString() ?? null,
      p.lastRemindedAt?.toISOString() ?? null,
      p.lastReminderStage ?? null,
      p.decidedAt?.toISOString() ?? null,
      p.rejectionReason ?? null,
    ]),
  );
}
