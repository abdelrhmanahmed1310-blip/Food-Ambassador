import { addDays } from "@/modules/inventory/rules";
import type { AgentKindCode } from "./rules";

/**
 * The agent activity timeline (DECISIONS.md ADR-188): one feed of what the
 * agents did and what people did with it, built from the records that
 * already exist — runs, proposals and the audit trail. Pure rules here.
 */

export const ACTIVITY_TYPES = [
  "RUN",
  "RUN_FAILED",
  "PROPOSED",
  "SCHEDULED",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "ACTED",
  "STOPPED",
  "SNOOZED",
  "ASSIGNED",
  "COMMENTED",
  "SETTINGS_CHANGED",
  "TRUST_RAISED",
  "TRUST_LOWERED",
  "ACTIONS_PAUSED",
  "ACTIONS_RESUMED",
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export type ActivityEvent = {
  /** Stable key for lists (record id and type). */
  key: string;
  at: Date;
  type: ActivityType;
  /** The agent; null for organization-wide events (the kill switch). */
  kind: AgentKindCode | null;
  /** What it is about: a proposal title, or a run's counts. */
  title: string;
  /** Who did it; null when the agent did. */
  actorUserId: string | null;
  /** Proposal kind, rejection reason, error, from/to autonomy and the like. */
  params: Record<string, string | number>;
  /** Path under the organization to open it. */
  link: string | null;
};

export const MAX_ACTIVITY_DAYS = 92;

/** The days to show: the last 7 by default, never more than 92 or in the future. */
export function activityWindow(raw: { from?: unknown; to?: unknown }, today: string) {
  const date = (v: unknown) =>
    typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
      ? v
      : null;
  let to = date(raw.to) ?? today;
  if (to > today) to = today;
  let from = date(raw.from) ?? addDays(to, -6);
  if (from > to) from = to;
  if (from < addDays(to, -(MAX_ACTIVITY_DAYS - 1))) from = addDays(to, -(MAX_ACTIVITY_DAYS - 1));
  return { from, to };
}

type ProposalRow = {
  id: string;
  kind: string;
  title: string;
  status: string;
  createdAt: Date;
  decidedAt: Date | null;
  decidedByUserId: string | null;
  actedByAgent: boolean;
  scheduledFor: Date | null;
  rejectionReason: string | null;
  expiredAt?: Date | null;
  agentKind: AgentKindCode;
};

/** A proposal's own events within [start, end): made, scheduled, then decided or carried out. */
export function proposalEvents(p: ProposalRow, start: Date, end: Date): ActivityEvent[] {
  const inside = (d: Date | null): d is Date => !!d && d >= start && d < end;
  const base = {
    kind: p.agentKind,
    title: p.title,
    link: `agents/inbox?status=${p.status}`,
  };
  const out: ActivityEvent[] = [];
  if (inside(p.createdAt)) {
    out.push({
      ...base,
      key: `${p.id}:PROPOSED`,
      at: p.createdAt,
      type: "PROPOSED",
      actorUserId: null,
      params: { proposal: p.kind },
    });
    // Scheduled by the agent within its limits (ADR-145), shown with the time it was due.
    if (p.scheduledFor)
      out.push({
        ...base,
        key: `${p.id}:SCHEDULED`,
        at: p.createdAt,
        type: "SCHEDULED",
        actorUserId: null,
        params: { proposal: p.kind, due: p.scheduledFor.toISOString() },
      });
  }
  if (inside(p.decidedAt)) {
    if (p.status === "APPROVED")
      out.push({
        ...base,
        key: `${p.id}:DECIDED`,
        at: p.decidedAt,
        type: p.actedByAgent ? "ACTED" : "APPROVED",
        actorUserId: p.actedByAgent ? null : p.decidedByUserId,
        params: { proposal: p.kind },
      });
    else if (p.status === "REJECTED")
      out.push({
        ...base,
        key: `${p.id}:DECIDED`,
        at: p.decidedAt,
        type: "REJECTED",
        actorUserId: p.decidedByUserId,
        params: { proposal: p.kind, ...(p.rejectionReason ? { reason: p.rejectionReason } : {}) },
      });
  }
  // Closed undecided past the agent's days (ADR-218).
  if (p.status === "EXPIRED" && inside(p.expiredAt ?? null))
    out.push({
      ...base,
      key: `${p.id}:EXPIRED`,
      at: p.expiredAt!,
      type: "EXPIRED",
      actorUserId: null,
      params: { proposal: p.kind },
    });
  return out;
}

/** Newest first; ties keep a fixed order so pages and exports agree. */
export function sortActivity(events: ActivityEvent[]) {
  return [...events].sort(
    (a, b) => b.at.getTime() - a.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

export const ACTIVITY_HEADERS = [
  "at",
  "agent",
  "event",
  "title",
  "by",
  "proposal_kind",
  "detail",
] as const;

export function activityCsvRow(e: ActivityEvent, actorName: string | null) {
  const { proposal, ...rest } = e.params;
  return [
    e.at.toISOString(),
    e.kind ?? "",
    e.type,
    e.title,
    e.actorUserId ? (actorName ?? "") : e.kind ? "agent" : "",
    proposal ?? "",
    Object.entries(rest)
      .map(([k, v]) => `${k}=${v}`)
      .join("; "),
  ];
}

export type AgentTally = {
  agent: AgentKindCode;
  runs: number;
  failedRuns: number;
  proposed: number;
  approved: number;
  rejected: number;
  actedByAgent: number;
  stopped: number;
};

/** Per agent, how many of each event the feed holds (ADR-192), agents in the given order. */
export function tallyActivity(events: readonly ActivityEvent[], kinds: readonly AgentKindCode[]) {
  const by = new Map<AgentKindCode, AgentTally>(
    kinds.map((agent) => [
      agent,
      {
        agent,
        runs: 0,
        failedRuns: 0,
        proposed: 0,
        approved: 0,
        rejected: 0,
        actedByAgent: 0,
        stopped: 0,
      },
    ]),
  );
  const field: Partial<Record<ActivityType, keyof Omit<AgentTally, "agent">>> = {
    RUN: "runs",
    RUN_FAILED: "failedRuns",
    PROPOSED: "proposed",
    APPROVED: "approved",
    REJECTED: "rejected",
    ACTED: "actedByAgent",
    STOPPED: "stopped",
  };
  for (const e of events) {
    const f = field[e.type];
    const t = e.kind ? by.get(e.kind) : undefined;
    if (f && t) t[f] += 1;
  }
  // Agents with nothing to tell are left out.
  return [...by.values()].filter((t) =>
    Object.entries(t).some(([k, v]) => k !== "agent" && (v as number) > 0),
  );
}

/** Events worth a person's eye in a briefing: done alone, stopped, rejected, failed. */
export const NOTABLE: ReadonlySet<ActivityType> = new Set([
  "ACTED",
  "STOPPED",
  "REJECTED",
  "RUN_FAILED",
  "TRUST_RAISED",
  "TRUST_LOWERED",
  "ACTIONS_PAUSED",
]);
