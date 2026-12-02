import "server-only";
import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import { runToolFrom, schema, tool } from "@/modules/assistant/tools";
import type { TenantContext } from "@/modules/tenancy/context";
import { agentActivity } from "./activity";
import { agentsBriefing } from "./briefing";
import { ACTIVITY_TYPES } from "./activity-rules";
import { agentsOverview } from "./overview";
import { agentPerformance } from "./performance";
import { AGENT_KINDS, type Finding } from "./rules";
import { getRun, listProposals } from "./service";

/**
 * What Claude may read when a manager asks about the agents (DECISIONS.md
 * ADR-189): the same services as the Agents pages — overview, activity
 * timeline, one run, the inbox and performance — as the person asking, so
 * it sees exactly what they may see. All read only: nothing is decided,
 * run or changed from a conversation.
 */

const date = z.string().refine(isCalendarDate, { error: "invalidDate" });
const kind = z.enum(AGENT_KINDS);
const KIND_HINT = `One of ${AGENT_KINDS.join(", ")}.`;
const short = (v: unknown, max = 600) => {
  const s = JSON.stringify(v ?? {});
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

export const AGENT_ASK_TOOLS = [
  tool({
    definition: {
      name: "agents_briefing",
      description:
        "Everything at once (ADR-192): proposals waiting for this person (oldest first), what agents will do by themselves and when, agents with problems, which are on, and over the last days a count per agent of runs, proposals, approvals, rejections, actions done alone and stops, with the notable events. Use it first for 'what is going on' questions.",
      input_schema: schema({
        days: { type: "integer", description: "How many days back, 1 to 31 (7 by default)." },
      }),
      strict: true,
    },
    input: z.object({ days: z.number().int().min(1).max(31).optional() }).strict(),
    async run(ctx, i) {
      return {
        data: await agentsBriefing(ctx, { days: i.days }),
        sources: [
          { label: "Agents overview", href: "/agents/overview" },
          { label: "Agent inbox", href: "/agents/inbox" },
          { label: "Agent activity", href: "/agents/activity" },
        ],
      };
    },
  }),
  tool({
    definition: {
      name: "agents_overview",
      description:
        "Every agent this person may see: switched on or off, how far it may go (SUGGEST, DRAFT or ACT), its last run, proposals waiting, this month's runs, approvals, rejections and actions taken alone, and health problems (failing, no access, not running), with branches at their own run hour by code. Also whether all agent actions are paused. Call it first for a general question.",
      input_schema: schema({}),
      strict: true,
    },
    input: z.object({}).strict(),
    async run(ctx) {
      const o = await agentsOverview(ctx);
      return {
        data: {
          actionsPaused: Boolean(o.actionsPausedAt),
          waiting: o.waiting,
          scheduled: o.scheduled,
          agents: o.agents,
        },
        sources: [{ label: "Agents overview", href: "/agents/overview" }],
      };
    },
  }),
  tool({
    definition: {
      name: "agent_activity",
      description:
        "The activity timeline, newest first: runs, failed runs, proposals, actions scheduled or done by the agent alone, stops, people's approvals and rejections (with the reason) and, for settings managers, settings, trust and kill-switch changes. Days default to the last 7, at most 92. At most 100 events are returned.",
      input_schema: schema({
        agent: {
          type: "string",
          description: `Only this agent. ${KIND_HINT}`,
          enum: [...AGENT_KINDS],
        },
        event: {
          type: "string",
          description: "Only this kind of event.",
          enum: [...ACTIVITY_TYPES],
        },
        from: { type: "string", description: "First day, YYYY-MM-DD." },
        to: { type: "string", description: "Last day, YYYY-MM-DD." },
      }),
      strict: true,
    },
    input: z
      .object({
        agent: kind.optional(),
        event: z.enum(ACTIVITY_TYPES).optional(),
        from: date.optional(),
        to: date.optional(),
      })
      .strict(),
    async run(ctx, i) {
      const a = await agentActivity(ctx, { agent: i.agent, type: i.event, from: i.from, to: i.to });
      const q = new URLSearchParams(
        Object.entries({ agent: i.agent, type: i.event, from: a.from, to: a.to }).filter(
          (e): e is [string, string] => Boolean(e[1]),
        ),
      ).toString();
      return {
        data: {
          from: a.from,
          to: a.to,
          more: a.truncated || a.events.length > 100,
          events: a.events.slice(0, 100).map((e) => ({
            at: e.at,
            agent: e.kind,
            event: e.type,
            title: e.title || null,
            // Who acted, without naming staff: a person, the agent, or nobody (organization-wide).
            by: e.actorUserId
              ? e.actorUserId === ctx.userId
                ? "you"
                : "a person"
              : e.kind
                ? "the agent"
                : null,
            runId: e.type === "RUN" || e.type === "RUN_FAILED" ? e.key.split(":")[0] : undefined,
            ...e.params,
          })),
        },
        sources: [{ label: "Agent activity", href: `/agents/activity?${q}` }],
      };
    },
  }),
  tool({
    definition: {
      name: "agent_run",
      description:
        "One agent run by its id (from agent_activity): status, day checked, counts, every finding with severity, code and figures, the proposals it made with their status, and Claude's explanation if one was written.",
      input_schema: schema({ runId: { type: "string", description: "The run's id." } }, ["runId"]),
      strict: true,
    },
    input: z.object({ runId: z.uuid() }).strict(),
    async run(ctx, i) {
      const r = await getRun(ctx, i.runId);
      return {
        data: {
          agent: r.agent.kind,
          status: r.status,
          startedAt: r.startedAt,
          businessDate: r.businessDate,
          summary: r.summary,
          error: r.error,
          findings: (r.findings as Finding[]).slice(0, 50).map((f) => ({
            severity: f.severity,
            code: f.code,
            params: f.params,
          })),
          proposals: r.proposals.slice(0, 50).map((p) => ({
            kind: p.kind,
            title: p.title,
            status: p.status,
            actedByAgent: p.actedByAgent,
          })),
          explanation: r.explanation?.en ?? null,
        },
        sources: [{ label: "Agent run", href: `/agents/runs/${r.id}` }],
      };
    },
  }),
  tool({
    definition: {
      name: "agent_proposals",
      description:
        "Proposals this person could decide, newest first (at most 50): OPEN waiting for a person, SCHEDULED to be done by the agent after its hold, or recently APPROVED, REJECTED, SUPERSEDED or EXPIRED (closed undecided). Each with its agent, kind, title, when it was made and its key figures.",
      input_schema: schema({
        status: {
          type: "string",
          description: "Which ones (OPEN by default).",
          enum: ["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"],
        },
        agent: {
          type: "string",
          description: `Only this agent. ${KIND_HINT}`,
          enum: [...AGENT_KINDS],
        },
      }),
      strict: true,
    },
    input: z
      .object({
        status: z
          .enum(["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"])
          .optional(),
        agent: kind.optional(),
      })
      .strict(),
    async run(ctx, i) {
      const r = await listProposals(ctx, { status: i.status });
      return {
        data: {
          status: r.status,
          proposals: r.items
            .filter((p) => !i.agent || p.agent.kind === i.agent)
            .slice(0, 50)
            .map((p) => ({
              agent: p.agent.kind,
              kind: p.kind,
              title: p.title,
              createdAt: p.createdAt,
              scheduledFor: p.scheduledFor,
              actedByAgent: p.actedByAgent,
              rejectionReason: p.rejectionReason,
              detail: short(p.detail),
              // Notes people left (ADR-194), without names.
              comments: p.comments.map((c) => ({
                by: c.userId === ctx.userId ? "you" : "a person",
                text: c.text,
              })),
            })),
        },
        sources: [{ label: "Agent inbox", href: `/agents/inbox?status=${r.status}` }],
      };
    },
  }),
  tool({
    definition: {
      name: "agent_performance",
      description:
        "Per agent, the last months from the records: runs, failed runs, findings by severity, proposals approved, rejected, stopped and done by the agent, the approval percent, readiness to act alone (READY, MIXED, TOO_FEW) and the main rejection reasons.",
      input_schema: schema({
        months: { type: "integer", description: "How many months, 1 to 6 (3 by default)." },
        agent: {
          type: "string",
          description: `Only this agent. ${KIND_HINT}`,
          enum: [...AGENT_KINDS],
        },
      }),
      strict: true,
    },
    input: z
      .object({ months: z.number().int().min(1).max(6).optional(), agent: kind.optional() })
      .strict(),
    async run(ctx, i) {
      const perf = await agentPerformance(ctx, i.months ?? 3);
      return {
        data: perf
          .filter((a) => !i.agent || a.kind === i.agent)
          .map((a) => ({
            agent: a.kind,
            readiness: a.readiness,
            approvalPercent: a.approvalPercent,
            totals: a.totals,
            months: a.months.map((m) => ({
              month: m.month,
              runs: m.runs,
              failedRuns: m.failedRuns,
              proposals: m.proposals,
              approved: m.approved,
              rejected: m.rejected,
              actedByAgent: m.actedByAgent,
              stopped: m.stopped,
            })),
            rejectionReasons: a.rejectionReasons,
          })),
        sources: [{ label: "Agent performance", href: "/agents/performance" }],
      };
    },
  }),
] as const;

export const AGENT_ASK_TOOL_DEFINITIONS: BetaTool[] = AGENT_ASK_TOOLS.map((t) => t.definition);

export async function runAgentAskTool(ctx: TenantContext, name: string, rawInput: unknown) {
  return runToolFrom(AGENT_ASK_TOOLS, ctx, name, rawInput);
}
