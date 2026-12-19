import "server-only";
import { z } from "zod";
import {
  agentControls,
  decideProposal,
  explainAgentRun,
  followUpFromInvestigation,
  getRun,
  compareWithPreviousRun,
  followUpFromOutside,
  proposalTemplates,
  investigateAgentFinding,
  liftProposalPause,
  listProposals,
  listRuns,
  pausedProposals,
  previewAgent,
  runAgentNow,
  runInvestigations,
  setAgentActionsPaused,
  stopScheduledAction,
  addProposalComment,
  BUILT_IN_NOTES_EN,
  mentionableFor,
} from "@/modules/agents/service";
import { agentActivity } from "@/modules/agents/activity";
import { agentsBriefing } from "@/modules/agents/briefing";
import { goLiveStatus } from "@/modules/agents/go-live";
import { ACTIVITY_TYPES } from "@/modules/agents/activity-rules";
import {
  assignProposals,
  decideProposals,
  snoozeProposals,
  stopScheduledActions,
} from "@/modules/agents/bulk";
import { SNOOZE_DAYS, snoozeProposal } from "@/modules/agents/snooze";
import { assignProposal } from "@/modules/agents/assign";
import { listInboxViews } from "@/modules/agents/inbox-views";
import { inboxCsv } from "@/modules/agents/inbox-export";
import { agentRunsCsv } from "@/modules/agents/runs-export";
import { agentPerformance } from "@/modules/agents/performance";
import { valueTargetProgress } from "@/modules/agents/value-targets";
import { agentChangelog } from "@/modules/agents/changelog";
import { agentValue } from "@/modules/agents/value-report";
import { agentReadiness } from "@/modules/agents/readiness";
import { agentLimitSuggestions } from "@/modules/agents/limit-suggestions";
import { AGENT_KINDS, PROPOSAL_KINDS, REJECTION_REASONS } from "@/modules/agents/rules";
import { agentTrustSteps, changeAgentTrust } from "@/modules/agents/trust";
import { agentSettingsView, updateAgentSettings } from "@/modules/agents/settings-io";
import { dropProposalLine, liftLinePauseByCodes, pausedLines } from "@/modules/agents/line-drops";
import { hasPermission } from "@/modules/access/authorize";
import { toPlain } from "@/modules/assistant/rules";
import { TOOLS as ASSISTANT_TOOLS, runTool } from "@/modules/assistant/tools";
import { featureOn } from "@/modules/features/access";
import type { TenantContext } from "@/modules/tenancy/context";

/**
 * The tools the MCP server offers (DECISIONS.md ADR-143). Each runs as the
 * key's person, with their current access, through the same service the app's
 * pages use: what they cannot see in the app, the tool cannot return.
 * - The business read tools are the AI assistant's (ADR-122): business fields
 *   only, never guest, staff or contact details.
 * - The agent tools read runs and proposals (ADR-140) and decide a proposal,
 *   which needs the `mcp:decide` scope and the person's own right to do the work.
 */

export type McpScope = "mcp:read" | "mcp:decide";

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  scope: McpScope;
  readOnly: boolean;
  /** Module switch the tool needs (ADR-137), if any. */
  feature?: string;
  run(ctx: TenantContext, input: unknown): Promise<McpToolResult>;
}

export type McpToolResult = { ok: true; data: unknown } | { ok: false; error: string };

const AGENTS = "agents.center";
const uuid = z.uuid();
const kind = z.enum(AGENT_KINDS);

const strict = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** Run a service call and turn refusals into a tool error, never an internal detail. */
async function attempt(fn: () => Promise<unknown>): Promise<McpToolResult> {
  try {
    return { ok: true, data: toPlain(await fn()) };
  } catch (error) {
    const code = (error as { code?: string }).code;
    const message = (error as { message?: string }).message ?? "";
    if (code === "FORBIDDEN" || code === "NOT_FOUND")
      return { ok: false, error: "Not permitted for this person, or not found." };
    if (code === "VALIDATION_FAILED") return { ok: false, error: "Invalid input." };
    if (code === "BUSINESS_RULE_VIOLATION" || code === "CONFLICT")
      return { ok: false, error: message.slice(0, 300) || "Refused by a business rule." };
    throw error;
  }
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> | null {
  const r = schema.safeParse(input ?? {});
  return r.success ? r.data : null;
}

const invalid: McpToolResult = { ok: false, error: "Invalid input." };

type Investigation = NonNullable<
  Awaited<ReturnType<typeof runInvestigations>> extends Map<number, infer V> ? V : never
>;

/** An investigation as an outside agent reads it (ADR-148): no user ids. */
const investigationView = (inv: Investigation) => ({
  id: inv.id,
  findingIndex: inv.findingIndex,
  status: inv.status,
  automatic: inv.automatic,
  result: inv.result,
  error: inv.error,
  model: inv.model,
  toolCalls: inv.toolCalls,
  createdAt: inv.createdAt,
});

/** A run as an outside agent reads it: no user ids. */
const runView = (
  r: Awaited<ReturnType<typeof getRun>>,
  investigations: Map<number, Investigation> = new Map(),
) => ({
  id: r.id,
  agent: r.agent.kind,
  autonomy: r.agent.autonomy,
  trigger: r.trigger,
  status: r.status,
  businessDate: r.businessDate,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
  summary: r.summary,
  findings: r.findings.map((f) => {
    const inv = investigations.get(f.index);
    return {
      // Its place in the run, also for other branches' findings left out (ADR-214).
      index: f.index,
      severity: f.severity,
      code: f.code,
      params: f.params,
      link: f.link ?? null,
      investigation: inv ? investigationView(inv) : null,
    };
  }),
  error: r.error,
  explanation: r.explanation,
  // Findings of branches outside this person's are left out, with the explanation (ADR-214).
  partial: r.partial,
  proposals: r.proposals.map((p) => ({
    id: p.id,
    kind: p.kind,
    status: p.status,
    title: p.title,
  })),
});

const agentTools: McpTool[] = [
  {
    name: "agents_briefing",
    title: "Agents briefing",
    description:
      "Start here. In one call, what this person needs to know about the agents (ADR-192): proposals waiting for them (oldest first, with hours waited), what agents will carry out by themselves and when, agents with problems (failing, no access, not running; a branch at its own hour by code, ADR-211), which agents are on and their last run, for settings managers this month's AI tokens and agent actions against the limits with each agent's share (ADR-202) and the switched-on agents that still need setup with what each misses (needsSetup, ADR-248), the product catalog gaps from the latest master data run (dataQuality, ADR-248), and over the last days (7 by default, at most 31) a count per agent of runs, proposals, approvals, rejections, actions done alone and stops, with the notable events. People are not named. Read only.",
    inputSchema: strict({
      days: { type: "integer", minimum: 1, maximum: 31, description: "How many days back (7)." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ days: z.number().int().min(1).max(31).optional() }), input);
      if (!i) return invalid;
      return attempt(() => agentsBriefing(ctx, { days: i.days }));
    },
  },
  {
    name: "get_agent_activity",
    title: "Agent activity",
    description:
      "The agents' activity timeline as this person sees it on Agents → Activity (ADR-188), newest first: runs, proposals, actions agents took alone, stops, people's decisions and — for settings managers — settings, trust and kill-switch changes. Days default to the last 7 (at most 92). A branch keeps only that branch's proposals. At most 500 events.",
    inputSchema: strict({
      agent: { type: "string", enum: [...AGENT_KINDS], description: "Only this agent." },
      branchId: { type: "string", description: "Only this branch's proposals and decisions." },
      event: { type: "string", enum: [...ACTIVITY_TYPES], description: "Only this kind of event." },
      from: { type: "string", description: "First day, YYYY-MM-DD." },
      to: { type: "string", description: "Last day, YYYY-MM-DD." },
      limit: { type: "integer", minimum: 1, maximum: 500, description: "At most this many (100)." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({
          agent: kind.optional(),
          branchId: uuid.optional(),
          event: z.enum(ACTIVITY_TYPES).optional(),
          from: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          to: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          limit: z.number().int().min(1).max(500).optional(),
        }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const a = await agentActivity(ctx, {
          agent: i.agent,
          branch: i.branchId,
          type: i.event,
          from: i.from,
          to: i.to,
        });
        return {
          from: a.from,
          to: a.to,
          truncated: a.truncated || a.events.length > (i.limit ?? 100),
          events: a.events.slice(0, i.limit ?? 100).map((e) => ({
            at: e.at,
            agent: e.kind,
            event: e.type,
            title: e.title,
            by: e.actorUserId ? (a.people[e.actorUserId] ?? null) : e.kind ? "agent" : null,
            ...e.params,
          })),
        };
      });
    },
  },
  {
    name: "list_agent_runs",
    title: "Agent runs",
    description:
      "Recent runs of the organization's agents (replenishment, daily close, invoice matching, food safety, menu & margin, waste & expiry, labour vs sales, supplier prices, customer win-back, delivery payouts, allergen labels) this person may see, newest first: status, day checked, counts and how many findings.",
    inputSchema: strict({
      agent: { type: "string", enum: [...AGENT_KINDS], description: "Only this agent." },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "At most this many (20)." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({ agent: kind.optional(), limit: z.number().int().min(1).max(100).optional() }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const runs = await listRuns(ctx, { limit: 200 });
        return runs
          .filter((r) => !i.agent || r.agent.kind === i.agent)
          .slice(0, i.limit ?? 20)
          .map((r) => ({
            id: r.id,
            agent: r.agent.kind,
            status: r.status,
            trigger: r.trigger,
            businessDate: r.businessDate,
            startedAt: r.startedAt,
            summary: r.summary,
            // The branch of a run at a branch's own hour; null: organization-wide (ADR-208).
            branch: r.branch?.code ?? null,
            // Counted for this person's branches (ADR-214, ADR-238).
            findings: r.counts.findings,
            proposals: r.counts.proposals,
            partial: r.counts.partial,
          }));
      });
    },
  },
  {
    name: "get_agent_run",
    title: "Agent run",
    description:
      "One agent run in full: its findings (index, severity, code, parameters, and Claude's latest investigation of each when there is one), counts, the proposals it made, and Claude's English and Arabic explanation when written. Also sinceLastRun (ADR-260): the previous successful run of the agent for the same branch or the whole organization (previousRunId, null when there is none) and the indexes of this run's findings that are new (newIndexes) or still there (stillIndexes), with the findings gone since (resolved: severity, code, parameters).",
    inputSchema: strict({ runId: { type: "string", description: "The run's ID." } }, ["runId"]),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ runId: uuid }), input);
      if (!i) return invalid;
      return attempt(async () => {
        const c = await compareWithPreviousRun(ctx, i.runId);
        return {
          ...runView(await getRun(ctx, i.runId), await runInvestigations(ctx, i.runId)),
          sinceLastRun: {
            previousRunId: c.previous?.id ?? null,
            newIndexes: c.previous ? c.added.map((f) => f.index) : [],
            stillIndexes: c.still.map((f) => f.index),
            resolved: c.resolved.map((f) => ({
              severity: f.severity,
              code: f.code,
              params: f.params,
            })),
          },
        };
      });
    },
  },
  {
    name: "list_agent_proposals",
    title: "Agent proposals",
    description:
      "Proposals from the agents that this person could carry out (suggested or draft purchase orders, credit requests, non-conformances, new dish prices, ingredient swaps), with their details. Open ones by default; SCHEDULED ones are actions an agent will carry out itself after its hold (scheduledFor), unless someone stops or decides them. Open ones a person snoozed (snoozedUntil, ADR-221) are left out unless snoozed is true. Also says whether agent actions are paused (actionsPausedAt). An approved proposal that made or changed a document carries its outcome now (ADR-245): state DONE / IN_PROGRESS / STOPPED, step, ref (the document number) and link.",
    inputSchema: strict({
      status: {
        type: "string",
        enum: ["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"],
        description: "Which proposals (OPEN).",
      },
      snoozed: {
        type: "boolean",
        description: "With OPEN: only the snoozed ones instead (false).",
      },
      agent: { type: "string", enum: [...AGENT_KINDS], description: "Only this agent's." },
      kind: { type: "string", enum: [...PROPOSAL_KINDS], description: "Only this kind." },
      branchId: {
        type: "string",
        description: "Only those for this branch or its warehouses (a branch the person works in).",
      },
      mine: { type: "boolean", description: "Only those handed to this person (false)." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({
          status: z
            .enum(["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"])
            .optional(),
          snoozed: z.boolean().optional(),
          agent: kind.optional(),
          kind: z.enum(PROPOSAL_KINDS).optional(),
          branchId: uuid.optional(),
          mine: z.boolean().optional(),
        }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const r = await listProposals(ctx, {
          status: i.status,
          snoozed: i.snoozed,
          agent: i.agent,
          kind: i.kind,
          branch: i.branchId,
          mine: i.mine,
        });
        const { pausedAt, noteTemplates } = await agentControls(ctx);
        // Who a note may ask to look (ADR-196, ADR-197), for proposals still to decide.
        const mentionable = await mentionableFor(
          ctx,
          r.items.filter((p) => p.status === "OPEN" || p.status === "SCHEDULED").map((p) => p.id),
        );
        return {
          status: r.status,
          // The filters applied (ADR-222); an invalid or unreachable one is ignored.
          filter: r.filter,
          // Snoozed open proposals not listed (or listed, with snoozed: true) (ADR-221).
          snoozedCount: r.snoozedCount,
          // The kill switch (ADR-145): while set, agents carry out nothing.
          actionsPausedAt: pausedAt,
          // The wording people use for notes (ADR-198, ADR-199): the organization's, else built-in.
          quickNotes: noteTemplates.length ? noteTemplates : [...BUILT_IN_NOTES_EN],
          proposals: r.items.map((p) => ({
            id: p.id,
            agent: p.agent.kind,
            kind: p.kind,
            status: p.status,
            title: p.title,
            detail: p.detail,
            runId: p.runId,
            createdAt: p.createdAt,
            scheduledFor: p.scheduledFor,
            snoozedUntil: p.snoozedUntil,
            // Last brought to people by a reminder, and at which stage (ADR-235).
            lastRemindedAt: p.lastRemindedAt,
            lastReminderStage: p.lastReminderStage,
            // Handed to (ADR-224): "you", a teammate's name, or null.
            assignedTo: p.assignedToUserId
              ? p.assignedToUserId === ctx.userId
                ? "you"
                : (r.assignees[p.assignedToUserId] ?? "a teammate")
              : null,
            decidedAt: p.decidedAt,
            decisionNote: p.decisionNote,
            rejectionReason: p.rejectionReason,
            // What became of an approved one (ADR-245): state, step, ref, link; null if none.
            outcome: r.outcomes[p.id] ?? null,
            // Notes people left (ADR-194).
            comments: p.comments.map((c) => ({
              at: c.createdAt,
              by: c.userId === ctx.userId ? "you" : c.user.name,
              text: c.text,
              // A teammate asked to look (ADR-196).
              asked: c.mentionedUserId
                ? c.mentionedUserId === ctx.userId
                  ? "you"
                  : (c.mentioned?.name ?? null)
                : null,
            })),
            mentionable: mentionable.get(p.id) ?? [],
          })),
        };
      });
    },
  },
  {
    name: "decide_agent_proposal",
    title: "Decide an agent proposal",
    description:
      "Approve or reject one open (or agent-scheduled) agent proposal as this person, with their own permissions, exactly as from the Agents inbox. Approving carries it out: submits a draft purchase order for approval, creates suggested draft orders, accepts an invoice exception with the credit request noted, raises a non-conformance, sets a dish's new price, makes a draft recipe with an ingredient swap (RECIPE_CHANGE) for a person to check and activate on the recipe page, makes a draft stock shipment (TRANSFER) for a person to dispatch, records that a manager takes on a roster review (ROSTER_REVIEW; no shift is changed), makes a cheaper approved supplier the product's preferred one (SUPPLIER_SWITCH), or makes a segment and a draft win-back campaign (WIN_BACK_CAMPAIGN; launching stays a person's). Rejecting a draft purchase order cancels it. Confirm with the person before approving.",
    inputSchema: strict(
      {
        proposalId: { type: "string", description: "The proposal's ID." },
        decision: { type: "string", enum: ["APPROVE", "REJECT"], description: "The decision." },
        reason: {
          type: "string",
          enum: [...REJECTION_REASONS],
          description:
            "Required to reject: not needed, already done, wrong amount (quantity, price or value), based on wrong data, bad timing, or other (explain in the note).",
        },
        note: { type: "string", maxLength: 500, description: "Why, kept with the decision." },
      },
      ["proposalId", "decision"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({
          proposalId: uuid,
          decision: z.enum(["APPROVE", "REJECT"]),
          reason: z.enum(REJECTION_REASONS).optional(),
          note: z.string().trim().max(500).optional(),
        }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const r = await decideProposal(ctx, i.proposalId, {
          decision: i.decision,
          reason: i.reason,
          note: i.note || undefined,
        });
        return { decision: i.decision, ...r };
      });
    },
  },
  {
    name: "export_agent_records",
    title: "Export agent records",
    description:
      'As this person, the same files as the CSV exports on the Agents pages (ADR-241), as CSV text for audits: what = "runs" (ADR-238: start/finish, agent, branch, trigger, status, findings by severity, proposals, only_your_branches, error; newest first, at most 1,000; branchId or "ORG" to narrow) or what = "inbox" (ADR-240: made at, agent, kind, title, status, branch, waiting hours, handed to, snoozed until, last reminded, decided at, rejection reason; with the inbox\'s status, snoozed, agent, kind, branchId and mine filters). Only what this person may see, counted for their branches.',
    inputSchema: strict(
      {
        what: { type: "string", enum: ["runs", "inbox"], description: "Which file." },
        status: {
          type: "string",
          enum: ["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"],
          description: "Inbox only: which proposals (OPEN).",
        },
        snoozed: { type: "boolean", description: "Inbox only, with OPEN: the snoozed ones." },
        agent: { type: "string", enum: [...AGENT_KINDS], description: "Inbox only: one agent." },
        kind: { type: "string", enum: [...PROPOSAL_KINDS], description: "Inbox only: one kind." },
        mine: { type: "boolean", description: "Inbox only: handed to this person." },
        branchId: {
          type: "string",
          description:
            'A branch the person works in; for runs also "ORG" (organization-wide runs).',
        },
      },
      ["what"],
    ),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            what: z.enum(["runs", "inbox"]),
            status: z
              .enum(["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"])
              .optional(),
            snoozed: z.boolean().optional(),
            agent: kind.optional(),
            kind: z.enum(PROPOSAL_KINDS).optional(),
            mine: z.boolean().optional(),
            branchId: z.union([uuid, z.literal("ORG")]).optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const file =
          i.what === "runs"
            ? await agentRunsCsv(ctx, { branch: i.branchId })
            : await inboxCsv(ctx, {
                status: i.status,
                snoozed: i.snoozed,
                agent: i.agent,
                kind: i.kind,
                mine: i.mine,
                branch: i.branchId === "ORG" ? undefined : i.branchId,
              });
        // Plain text for an agent to read: no byte-order mark, one row per line.
        const csv = file.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
        return {
          filename: i.what === "runs" ? "agent-runs.csv" : "agent-inbox.csv",
          rows: Math.max(csv.trim().split("\n").length - 1, 0),
          csv,
        };
      });
    },
  },
  {
    name: "get_agent_setup",
    title: "Agent setup check",
    description:
      "For settings managers: what each agent still needs before it can do its work (ADR-243) — its access, the organization's data (reorder levels, priced supplier items, tills, monitoring points, lots with expiry dates, dishes and food cost targets, rosters, salaries, consenting customers, payout statements, approved labels) and its own settings. Per agent: kind, enabled, ready, and checks with key, ok, required, count where counted, and link (a page under /o/{org}/ where it is fixed). Counts only; nothing is changed.",
    inputSchema: strict({}),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx) {
      return attempt(async () => ({ agents: await agentReadiness(ctx) }));
    },
  },
  {
    name: "list_inbox_views",
    title: "Saved inbox views",
    description:
      "This person's saved Agents inbox views (ADR-227): a name and the filters it keeps (agent, kind, branchId as branch, mine). Pass the filters to list_agent_proposals to see what the view shows now, within the person's current access.",
    inputSchema: strict({}),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx) {
      return attempt(async () => ({
        views: (await listInboxViews(ctx)).map((v) => ({ name: v.name, filters: v.filters })),
      }));
    },
  },
  {
    name: "snooze_agent_proposals",
    title: "Snooze several agent proposals",
    description:
      "As this person, snooze up to 50 open agent proposals together, for days (1, 3 or 7) or until a day (until, YYYY-MM-DD, up to 30 days ahead), exactly as snooze_agent_proposal for each (ADR-239): the same checks and audit. One that can't be snoozed (not open, not this person's to decide) is listed in failed and the others are still snoozed; a wrong day count or date refuses the whole batch.",
    inputSchema: strict(
      {
        proposalIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 50,
          description: "The proposals' IDs.",
        },
        days: { type: "integer", enum: [...SNOOZE_DAYS], description: "Days to snooze them." },
        until: { type: "string", description: "Or snooze until this day, YYYY-MM-DD." },
      },
      ["proposalIds"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            proposalIds: z.array(uuid).min(1).max(50),
            days: z.number().int().optional(),
            until: z.string().optional(),
          })
          .strict()
          .refine((v) => v.days !== undefined || v.until !== undefined),
        input,
      );
      if (!i) return invalid;
      return attempt(async () =>
        snoozeProposals(ctx, {
          ids: i.proposalIds,
          ...(i.until !== undefined ? { until: i.until } : { days: i.days }),
        }),
      );
    },
  },
  {
    name: "assign_agent_proposal",
    title: "Hand an agent proposal to a teammate",
    description:
      "As this person, hand one open agent proposal to a teammate who could also decide it, or back to no one with userId empty (ADR-224), exactly as Hand on in the Agents inbox. The teammate is told in the app and finds it with mine: true in list_agent_proposals; reminders go to them instead of every decider. Anyone who could decide it still may. The teammates who could decide each proposal are its mentionable list in list_agent_proposals. Confirm with the person first; audited.",
    inputSchema: strict(
      {
        proposalId: { type: "string", description: "The proposal's ID." },
        userId: {
          type: "string",
          description: "The teammate's user ID; empty to hand it back to no one.",
        },
      },
      ["proposalId", "userId"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({ proposalId: uuid, userId: z.union([z.literal(""), uuid]) }).strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => assignProposal(ctx, i.proposalId, { userId: i.userId }));
    },
  },
  {
    name: "assign_agent_proposals",
    title: "Hand several agent proposals to a teammate",
    description:
      "As this person, hand up to 50 open agent proposals to one teammate together, or back to no one with userId empty (ADR-226), exactly as assign_agent_proposal for each: the same checks, notice and audit. One the teammate couldn't decide, or that is no longer open, is listed in failed and the others still go to them. Confirm with the person first.",
    inputSchema: strict(
      {
        proposalIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 50,
          description: "The proposals' IDs.",
        },
        userId: {
          type: "string",
          description: "The teammate's user ID; empty to hand them back to no one.",
        },
      },
      ["proposalIds", "userId"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            proposalIds: z.array(uuid).min(1).max(50),
            userId: z.union([z.literal(""), uuid]),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => assignProposals(ctx, { ids: i.proposalIds, userId: i.userId }));
    },
  },
  {
    name: "snooze_agent_proposal",
    title: "Snooze an agent proposal",
    description:
      "As this person, snooze one open agent proposal for 1, 3 or 7 days, or until a chosen day (until, YYYY-MM-DD, up to 30 days ahead; it comes back at the start of that day in the organization's time zone, ADR-231), or wake it with days 0 (ADR-221), exactly as Snooze in the Agents inbox. Until then it is left out of list_agent_proposals, the briefing and the overview counts, gets no reminders and is not closed as stale; it can still be decided. Anyone who could decide it may; audited.",
    inputSchema: strict(
      {
        proposalId: { type: "string", description: "The proposal's ID." },
        days: {
          type: "integer",
          enum: [0, ...SNOOZE_DAYS],
          description: "Days to snooze it; 0 wakes it now.",
        },
        until: { type: "string", description: "Or snooze until this day, YYYY-MM-DD." },
      },
      ["proposalId"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            proposalId: uuid,
            days: z.number().int().optional(),
            until: z.string().optional(),
          })
          .strict()
          .refine((v) => v.until !== undefined || v.days !== undefined),
        input,
      );
      if (!i) return invalid;
      return attempt(async () =>
        snoozeProposal(
          ctx,
          i.proposalId,
          i.until !== undefined ? { until: i.until } : { days: i.days },
        ),
      );
    },
  },
  {
    name: "decide_agent_proposals",
    title: "Decide several agent proposals",
    description:
      "Approve or reject up to 50 open (or agent-scheduled) agent proposals of one kind together as this person, with one decision, reason and note (ADR-219). Each is decided on its own exactly as with decide_agent_proposal — the same permission check and the same outcome — so one that cannot be decided is listed in failed and the others still go ahead. Proposals of different kinds are refused. Confirm with the person, naming the proposals, before approving.",
    inputSchema: strict(
      {
        proposalIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 50,
          description: "The proposals' IDs, all of one kind.",
        },
        decision: { type: "string", enum: ["APPROVE", "REJECT"], description: "The decision." },
        reason: {
          type: "string",
          enum: [...REJECTION_REASONS],
          description: "Required to reject, as for decide_agent_proposal.",
        },
        note: { type: "string", maxLength: 500, description: "Why, kept with each decision." },
      },
      ["proposalIds", "decision"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({
          proposalIds: z.array(uuid).min(1).max(50),
          decision: z.enum(["APPROVE", "REJECT"]),
          reason: z.enum(REJECTION_REASONS).optional(),
          note: z.string().trim().max(500).optional(),
        }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const r = await decideProposals(ctx, {
          ids: i.proposalIds,
          decision: i.decision,
          reason: i.reason,
          note: i.note || undefined,
        });
        return { decision: i.decision, ...r };
      });
    },
  },
  {
    name: "get_agent_value",
    title: "What the agents found or saved",
    description:
      "Month by month (the last 6 by default, at most 24, in the organization's calendar), per agent this person may see and in total: the proposals approved or carried out by agents, as counts per metric and, only where the proposal itself records an amount, money per currency (ADR-252): CREDITS_REQUESTED (credit notes asked from suppliers), PAYOUTS_CLAIMED (owed by delivery platforms), STOCK_SAVED (value of stock moved before expiry); counted only: CHEAPER_SUPPLIERS, PRICES_FIXED, INGREDIENTS_SWAPPED, CAMPAIGNS_DRAFTED. Requested and claimed are not received. Each month also has byBranch (ADR-258): the same per branch (by code; branch null for organization-wide ones such as invoice credits); a person who works in some branches sees only those. Also targets (ADR-261): this month so far against each monthly target set for the whole organization — agent, metric, target, currency, achieved, percent (rounded down, may pass 100) and met (these null for a person who works in some branches only), and byBranch (ADR-263): each branch's estimated share of the target by its share of this month's sales (salesShare %, target), with achieved, percent and met only where a branch's amount is recorded (stock saved); such a person gets only their branches. Read only.",
    inputSchema: strict({
      months: {
        type: "integer",
        minimum: 1,
        maximum: 24,
        description: "How many months back (6).",
      },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, args) {
      const i = parse(z.object({ months: z.number().int().min(1).max(24).optional() }), args);
      if (!i) return invalid;
      return attempt(async () => ({
        ...(await agentValue(ctx, i.months ?? 6)),
        targets: await valueTargetProgress(ctx),
      }));
    },
  },
  {
    name: "get_agent_performance",
    title: "Agent performance",
    description:
      "How each agent this person may see did, month by month (up to 12 months), counted from the records: runs and failed runs, findings by severity, proposals made, approved and rejected by people, superseded, expired (closed undecided), open, carried out by the agent, stopped during a hold, follow-ups taken, median hours to a decision, decisions timed against the agent's reminder hours and how many were made within them (decisionsTimed, decidedWithinHours; ADR-230) and AI tokens; the approval rate, the readiness hint (READY: at least 20 decisions, 90 % or more approved and none rejected this month; MIXED; TOO_FEW) and why people rejected its proposals, overall and month by month. For settings managers, also what may be done next: RAISE to act within limits (with whether the person must confirm reading the record), LOWER back to proposing, or NONE; and limitSuggestion: a per-order amount (replenishment) or price-rise percent (menu & margin) worked out from the last 90 days of decisions — the highest value people approved below the lowest they rejected as the wrong amount, with at least 10 approvals — only a suggestion; to use it, confirm with the person and save it with update_agent_settings.",
    inputSchema: strict({
      agent: { type: "string", enum: [...AGENT_KINDS], description: "Only this agent." },
      months: { type: "integer", minimum: 1, maximum: 12, description: "How many months (6)." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({ agent: kind.optional(), months: z.number().int().min(1).max(12).optional() }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        const perf = (await agentPerformance(ctx, i.months ?? 6)).filter(
          (a) => !i.agent || a.kind === i.agent,
        );
        const manager = hasPermission(ctx.grants, "org.settings.manage");
        const steps = manager
          ? await agentTrustSteps(ctx, new Map(perf.map((a) => [a.kind, a.readiness])))
          : [];
        const suggestions = manager ? await agentLimitSuggestions(ctx) : [];
        const agents = perf.map((a) => {
          const t = steps.find((s) => s.kind === a.kind);
          return {
            agent: a.kind,
            readiness: a.readiness,
            approvalPercent: a.approvalPercent,
            totals: a.totals,
            months: a.months,
            rejectionReasons: a.rejectionReasons,
            reasonsByMonth: a.reasonsByMonth,
            ...(t ? { autonomy: t.autonomy, nextStep: t.step } : {}),
            ...(manager
              ? { limitSuggestion: suggestions.find((s) => s.agent === a.kind) ?? null }
              : {}),
          };
        });
        return { agents };
      });
    },
  },
  {
    name: "change_agent_trust",
    title: "Let an agent act, or take it back",
    description:
      "As this person (a settings manager), let a switched-on agent act within the limits in its settings (RAISE), or take it back to proposing (LOWER), exactly as from the Performance page. Replenishment, daily close (holding tills left open), invoice matching, food safety, menu & margin, waste & expiry, supplier prices and allergen labels (making a new label for review) can act; the others only propose. Read get_agent_performance first: when nextStep says the record must be confirmed, show the person the agent's record and set recordRead only after they confirm they have read it. Whoever raises it lends the agent their access. Confirm with the person before changing.",
    inputSchema: strict(
      {
        agent: { type: "string", enum: [...AGENT_KINDS], description: "The agent." },
        direction: { type: "string", enum: ["RAISE", "LOWER"], description: "Raise or lower." },
        recordRead: {
          type: "boolean",
          description: "The person confirmed they read the agent's record (needed unless READY).",
        },
      },
      ["agent", "direction"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.object({
          agent: kind,
          direction: z.enum(["RAISE", "LOWER"]),
          recordRead: z.boolean().optional(),
        }),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => ({
        agent: i.agent,
        ...(await changeAgentTrust(ctx, i.agent, {
          direction: i.direction,
          recordRead: i.recordRead,
        })),
      }));
    },
  },
  {
    name: "get_agent_settings",
    title: "Agent settings",
    description:
      "For a settings manager: each agent's settings as on the Agents page — on or off, autonomy (and which levels it offers), run hour (0–23, the organization's time zone) and weekdays (1 = Monday … 7 = Sunday), and its own settings: the warehouses or branches it covers (by code; empty means all), thresholds, and the limits it acts within (order amounts, actions per run, price rise percent, hold hours). Each agent also has a readable reminders block (ADR-233): hours before the deciders are reminded and before the second reminder, days before open proposals are closed undecided (0 = never), and its backup for the second reminder by name; noticeHours gives the organization's hours for agent notices (from/until, local; null = any time); remindersPausedUntil, when set and ahead, means reminders and closing are paused until then (ADR-236). Use these to explain why someone was or wasn't reminded.",
    inputSchema: strict({
      agent: { type: "string", enum: [...AGENT_KINDS], description: "Only this agent." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ agent: kind.optional() }), input);
      if (!i) return invalid;
      return attempt(async () => ({
        // When agent notices may go out (ADR-225), and a pause of reminders and closing (ADR-236).
        ...(await agentControls(ctx).then((c) => ({
          noticeHours: c.notifyHours,
          remindersPausedUntil: c.remindersPausedUntil,
        }))),
        agents: (await agentSettingsView(ctx)).filter((a) => !i.agent || a.agent === i.agent),
      }));
    },
  },
  {
    name: "preview_agent",
    title: "Preview an agent",
    description:
      "For a settings manager: what one agent would find and propose now with its saved settings, run as this person (who must be able to do its work) — nothing is saved, proposed, drafted or sent, Claude is not called and no usage is counted. Use it to tune settings before switching an agent on: save them with update_agent_settings (the agent can stay off), then preview. A real run also leaves out what people paused or approved recently.",
    inputSchema: strict(
      { agent: { type: "string", enum: [...AGENT_KINDS], description: "The agent." } },
      ["agent"],
    ),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ agent: kind }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => {
        const r = await previewAgent(ctx, i.agent);
        return {
          agent: i.agent,
          summary: r.summary,
          findings: r.findings.map((f) => ({
            severity: f.severity,
            code: f.code,
            params: f.params,
          })),
          proposals: r.proposals.map((p) => ({ kind: p.kind, title: p.title })),
        };
      });
    },
  },
  {
    name: "update_agent_settings",
    title: "Change an agent's settings",
    description:
      "As this person (a settings manager), change some of one agent's settings, exactly as saving the Agents page; what is not given stays as it is. Read get_agent_settings first. Settings are validated as on the page; warehouses and branches are given by code, and supplier and warehouse limits as [{ supplier: code, maxOrderAmount }] and [{ warehouse: code, maxOrderAmount }], and branch exceptions for daily close, food safety and labour vs sales as [{ branch: code, off, ...its own thresholds }]. Switching an agent on, or saving it while on, lends it this person's access. To let an agent act within limits, prefer change_agent_trust, which reads its record first. Confirm the change with the person before calling.",
    inputSchema: strict(
      {
        agent: { type: "string", enum: [...AGENT_KINDS], description: "The agent." },
        enabled: { type: "boolean", description: "Switch it on or off." },
        autonomy: {
          type: "string",
          enum: ["SUGGEST", "DRAFT", "ACT"],
          description: "How far it may go.",
        },
        runHour: {
          type: "integer",
          minimum: 0,
          maximum: 23,
          description: "Local hour of its run.",
        },
        runDays: {
          type: "array",
          items: { type: "integer", minimum: 1, maximum: 7 },
          minItems: 1,
          maxItems: 7,
          description: "ISO weekdays it runs on.",
        },
        extraRunHours: {
          type: "array",
          items: { type: "integer", minimum: 0, maximum: 23 },
          maxItems: 3,
          description:
            "More local hours it runs at on those days (replenishment, food safety and waste & expiry only; [] for once a day).",
        },
        settings: {
          type: "object",
          description:
            "Some of the agent's own settings, by the names get_agent_settings returns (warehouses and branches as lists of codes; supplierLimits with supplier codes).",
        },
      },
      ["agent"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ agent: kind }).passthrough(), input);
      if (!i) return invalid;
      const { agent, ...patch } = i as { agent: (typeof AGENT_KINDS)[number] } & Record<
        string,
        unknown
      >;
      return attempt(async () => updateAgentSettings(ctx, agent, patch));
    },
  },
  {
    name: "list_paused_items",
    title: "What the agents stopped proposing",
    description:
      "What the agents hold back because people rejected it twice in 30 days as not needed or already done, until when, for the records this person could decide: dish prices, credit requests and non-conformances (by the latest rejected proposal), and products left out of a warehouse's order suggestions (by warehouse code and SKU).",
    inputSchema: strict({}),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx) {
      return attempt(async () => ({
        proposals: (await pausedProposals(ctx)).map((p) => ({
          proposalId: p.proposalId,
          agent: p.agent,
          kind: p.kind,
          title: p.title,
          pausedUntil: p.until,
        })),
        products: (await pausedLines(ctx)).map((p) => ({
          warehouse: p.warehouse,
          sku: p.sku,
          name: p.name,
          pausedUntil: p.until,
        })),
      }));
    },
  },
  {
    name: "lift_pause",
    title: "Let an agent propose something again",
    description:
      'As this person, let an agent propose again what it stopped proposing after repeated rejections: give either the proposalId from list_paused_items, or a warehouse code and SKU for a product. Exactly as "Allow proposing this again" in the Agents inbox, for whoever could decide it; audited. Confirm with the person first.',
    inputSchema: strict({
      proposalId: { type: "string", description: "A paused record's latest rejected proposal." },
      warehouse: { type: "string", description: "Warehouse code (with sku)." },
      sku: { type: "string", description: "Product SKU (with warehouse)." },
    }),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z.union([
          z.object({ proposalId: uuid }).strict(),
          z
            .object({
              warehouse: z.string().trim().min(1).max(60),
              sku: z.string().trim().min(1).max(60),
            })
            .strict(),
        ]),
        input,
      );
      if (!i) return invalid;
      return attempt(async () =>
        "proposalId" in i
          ? liftProposalPause(ctx, i.proposalId)
          : liftLinePauseByCodes(ctx, i.warehouse, i.sku),
      );
    },
  },
  {
    name: "drop_suggestion_line",
    title: "Drop a product from an order suggestion",
    description:
      "As this person, take one product (by SKU) out of an open order suggestion (REORDER) from the replenishment agent, with a reason, exactly as in the Agents inbox: the rest stays to be approved, and the suggestion's total and the reorder rules it will order are updated. Reasons: not needed, already done, wrong amount, based on wrong data, bad timing, or other (explain in the note). Dropping the same product as not needed or already done twice within 30 days pauses it for that warehouse. The last line cannot be dropped; reject the suggestion instead. Needs the right to order for the suggestion's warehouse. Confirm with the person first.",
    inputSchema: strict(
      {
        proposalId: { type: "string", description: "The order suggestion's ID." },
        sku: { type: "string", description: "The product to drop." },
        reason: { type: "string", enum: [...REJECTION_REASONS], description: "Why." },
        note: { type: "string", maxLength: 500, description: "Needed for OTHER." },
      },
      ["proposalId", "sku", "reason"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            proposalId: uuid,
            sku: z.string().trim().min(1).max(60),
            reason: z.enum(REJECTION_REASONS),
            note: z.string().trim().max(500).optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () =>
        dropProposalLine(ctx, i.proposalId, { sku: i.sku, reason: i.reason, note: i.note }),
      );
    },
  },
  {
    name: "run_agent_now",
    title: "Run an agent now",
    description:
      "As this person (a settings manager), run one agent now, exactly as Run now on the Agents page: as the agent's person when it is switched on, otherwise as this person. It checks what it would on its schedule (the daily close: yesterday), records the run, and makes its proposals; one that may act within limits schedules its actions after the hold. Returns the run in full, as get_agent_run. Counts as an agent run in usage.",
    inputSchema: strict(
      { agent: { type: "string", enum: [...AGENT_KINDS], description: "The agent." } },
      ["agent"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ agent: kind }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => {
        const r = await runAgentNow(ctx, i.agent);
        return runView(await getRun(ctx, r.runId), await runInvestigations(ctx, r.runId));
      });
    },
  },
  {
    name: "stop_agent_actions",
    title: "Stop several agents' scheduled actions",
    description:
      "As this person, stop up to 50 actions the agents scheduled to carry out themselves (SCHEDULED proposals from list_agent_proposals, of any kind) together, exactly as stop_agent_action for each (ADR-220): each goes back to the inbox as an open proposal. Each is stopped on its own, with the same permission check and audit; one that can't be stopped (already carried out or decided, not this person's) is listed in failed and the others are still stopped.",
    inputSchema: strict(
      {
        proposalIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 50,
          description: "The scheduled proposals' IDs.",
        },
      },
      ["proposalIds"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ proposalIds: z.array(uuid).min(1).max(50) }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => stopScheduledActions(ctx, { ids: i.proposalIds }));
    },
  },
  {
    name: "stop_agent_action",
    title: "Stop an agent's scheduled action",
    description:
      "As this person, stop one action an agent scheduled to carry out itself (a SCHEDULED proposal from list_agent_proposals) before its hold ends, exactly as Stop in the Agents inbox: it goes back to the inbox as an open proposal for a person to decide. Anyone who could decide the proposal may stop it; audited.",
    inputSchema: strict({ proposalId: { type: "string", description: "The proposal's ID." } }, [
      "proposalId",
    ]),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ proposalId: uuid }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => {
        await stopScheduledAction(ctx, i.proposalId);
        return { proposalId: i.proposalId, status: "OPEN" };
      });
    },
  },
  {
    name: "comment_on_agent_proposal",
    title: "Leave a note on an agent proposal",
    description:
      "As this person, leave a short note (at most 500 characters) on an OPEN or SCHEDULED proposal they could decide, exactly as in the Agents inbox (ADR-194): for example 'checking with the supplier' or 'done by hand'. It changes nothing about the proposal; others who could decide it see the note. Prefer one of the organization's quickNotes from list_agent_proposals when it fits, so notes read the same as people's (ADR-199). Optionally ask one teammate to look (ADR-196): mentionUserId from the proposal's `mentionable` in list_agent_proposals; they get an in-app notification. Confirm with the person before asking someone. E-mail addresses and phone numbers are removed. Audited without the text.",
    inputSchema: strict(
      {
        proposalId: { type: "string", description: "The proposal's ID." },
        text: { type: "string", description: "The note, at most 500 characters." },
        mentionUserId: {
          type: "string",
          description:
            "Optional: a userId from the proposal's mentionable list, to ask them to look.",
        },
      },
      ["proposalId", "text"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            proposalId: uuid,
            text: z.string().min(1).max(500),
            mentionUserId: uuid.optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () =>
        addProposalComment(ctx, i.proposalId, { text: i.text, mentionUserId: i.mentionUserId }),
      );
    },
  },
  {
    name: "pause_agent_actions",
    title: "Pause or resume all agent actions",
    description:
      "As this person (a settings manager), the kill switch of the Agents page: paused true stops every agent from carrying anything out and returns every scheduled action to the inbox as an open proposal; paused false lets agents that may act within limits act again (nothing returned to the inbox is rescheduled). Agents keep running and proposing either way. Audited. Pause at once when the person asks; confirm with them before resuming.",
    inputSchema: strict(
      { paused: { type: "boolean", description: "True to pause, false to resume." } },
      ["paused"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ paused: z.boolean() }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => setAgentActionsPaused(ctx, i.paused));
    },
  },
  {
    name: "investigate_agent_finding",
    title: "Have Claude investigate a finding",
    description:
      "As this person (who may use the assistant), have Claude investigate one finding of a successful agent run, exactly as Investigate on the run page: Claude reads more with read-only tools, with this person's access, and writes a summary, likely causes and one draft next step (MESSAGE, CHECK or CHANGE) in English and Arabic. Nothing is changed or sent. Needs the assistant switched on; uses the organization's AI tokens and stops at its monthly AI limit. When the finding already has a successful investigation it is returned as it is (reused: true) unless again is true. Give the finding's index from get_agent_run.",
    inputSchema: strict(
      {
        runId: { type: "string", description: "The run's ID." },
        findingIndex: { type: "integer", minimum: 0, description: "The finding's index." },
        again: {
          type: "boolean",
          description: "Investigate again even when it was already investigated.",
        },
      },
      ["runId", "findingIndex"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            runId: uuid,
            findingIndex: z.number().int().min(0).max(999),
            again: z.boolean().optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(async () => {
        if (!i.again) {
          const latest = (await runInvestigations(ctx, i.runId)).get(i.findingIndex);
          if (latest?.status === "OK") return { reused: true, ...investigationView(latest) };
        }
        await investigateAgentFinding(ctx, i.runId, i.findingIndex);
        const made = (await runInvestigations(ctx, i.runId)).get(i.findingIndex)!;
        return { reused: false, ...investigationView(made) };
      });
    },
  },
  {
    name: "follow_up_from_investigation",
    title: "Add an investigation's next step to the inbox",
    description:
      "As this person (who may use the assistant), add the next step of a successful investigation to the Agents inbox as a follow-up proposal (FOLLOW_UP), exactly as on the run page; a person accepts it with decide_agent_proposal. Adding the same investigation again returns the follow-up already made. Nothing is changed or sent.",
    inputSchema: strict(
      { investigationId: { type: "string", description: "The investigation's ID." } },
      ["investigationId"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ investigationId: uuid }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => ({
        proposalId: (await followUpFromInvestigation(ctx, i.investigationId)).id,
      }));
    },
  },
  {
    name: "get_agent_changelog",
    title: "How the agents' setup changed",
    description:
      "For settings managers (ADR-264): how the agents' setup changed in the last days (30 by default, at most 90), newest first, from the audit log — settings saved (changes.changed: each field with from and to; enabled, autonomy, runHour, runDays, extraRunHours and the agent's own settings), trust raised or lowered, actions paused or resumed, reminders paused or resumed, notice hours, note templates, the agents' week, how long history is kept and purges, value targets. Each entry: at, action, agent (kind, or null for the whole organization), by (the person's name, null for a scheduled job), via (MCP when made through it) and changes, with people named instead of their IDs. Use it to explain why an agent behaves differently from before. At most 200 entries. Read only.",
    inputSchema: strict({
      days: { type: "integer", minimum: 1, maximum: 90, description: "How many days back (30)." },
      agent: {
        type: "string",
        enum: [...AGENT_KINDS],
        description: "Only this agent's changes (and none of the organization-wide ones).",
      },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            days: z.number().int().min(1).max(90).optional(),
            agent: z.enum(AGENT_KINDS).optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      return attempt(() => agentChangelog(ctx, i));
    },
  },
  {
    name: "get_go_live_status",
    title: "A new organization's set-up progress",
    description:
      "For settings managers, while the go-live readiness agent is switched on (ADR-288): the organization's set-up steps in order — BRANCHES, WAREHOUSES, PRODUCTS, SUPPLIERS, SUPPLIER_PRICES (count is the percent of bought products priced; done from 80 %), OPENING_STOCK, RECIPES, MENU, STOCK_LEVELS, and as the agent is set EMPLOYEES, FOOD_SAFETY, BUSINESS_CUSTOMERS — each with done, count (what there is now) and link (the page or upload template, relative to the organization), plus done, total, ready and next (the first three still to do). Counted now, not from the last run. Use it to guide a customer through their set-up, one upload at a time. Returns { active: false } when the agent is off or the person is not a settings manager. Read only.",
    inputSchema: strict({}),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({}).strict(), input);
      if (!i) return invalid;
      return attempt(async () => {
        const status = await goLiveStatus(ctx);
        return status ? { active: true, ...status } : { active: false };
      });
    },
  },
  {
    name: "get_proposal_templates",
    title: "Proposal kinds and how to suggest a follow-up",
    description:
      "Before explaining a proposal or suggesting a next step (ADR-259): every kind of agent proposal with the agents that make it, who decides it, what approving it does and whether the agent may carry it out by itself within limits; and how to call propose_follow_up — its step kinds (MESSAGE, CHECK, CHANGE), fields with their limits, examples and the open follow-ups allowed per run. Give a runId to also get how many more outside follow-ups that run takes and whether this person may add one. Nothing is changed.",
    inputSchema: strict({
      runId: { type: "string", description: "Optional: a run you plan to suggest a next step on." },
    }),
    scope: "mcp:read",
    readOnly: true,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ runId: uuid.optional() }).strict(), input);
      if (!i) return invalid;
      return attempt(() => proposalTemplates(ctx, i.runId));
    },
  },
  {
    name: "propose_follow_up",
    title: "Suggest a next step on an agent run",
    description:
      "As this person, put a next step you suggest on one agent run into the Agents inbox, as a follow-up (FOLLOW_UP) for a person to take on — the same as a Claude investigation's next step. Give its kind (MESSAGE: a message to send, CHECK: what to look at, CHANGE: a change to consider), a title and a body (optionally in Arabic too) and your name as source. Read get_agent_run first and base it on its findings. Nothing is changed or sent; at most 5 open follow-ups from outside agents per run. Confirm with the person first.",
    inputSchema: strict(
      {
        runId: { type: "string", description: "The run's ID." },
        kind: {
          type: "string",
          enum: ["MESSAGE", "CHECK", "CHANGE"],
          description: "What kind of step.",
        },
        title: { type: "string", maxLength: 200, description: "Short title." },
        body: {
          type: "string",
          maxLength: 2000,
          description: "What to do, with the figures it relies on.",
        },
        titleAr: { type: "string", maxLength: 200, description: "The title in Arabic." },
        bodyAr: { type: "string", maxLength: 2000, description: "The body in Arabic." },
        source: { type: "string", maxLength: 80, description: "Who suggests it (your name)." },
      },
      ["runId", "kind", "title", "body"],
    ),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(
        z
          .object({
            runId: uuid,
            kind: z.enum(["MESSAGE", "CHECK", "CHANGE"]),
            title: z.string().max(200),
            body: z.string().max(2000),
            titleAr: z.string().max(200).optional(),
            bodyAr: z.string().max(2000).optional(),
            source: z.string().max(80).optional(),
          })
          .strict(),
        input,
      );
      if (!i) return invalid;
      const { runId, ...rest } = i;
      return attempt(async () => ({
        proposalId: (await followUpFromOutside(ctx, runId, rest)).id,
      }));
    },
  },
  {
    name: "explain_agent_run",
    title: "Have Claude explain a run again",
    description:
      "As this person (who may use the assistant), have Claude write the explanation of a successful agent run again, in English and Arabic, from business data only, exactly as Explain again on the run page. For a person who sees only some branches of an organization run, it is written for those branches only and kept for them (ADR-216). Needs the assistant switched on; uses the organization's AI tokens and stops at its monthly AI limit. Read get_agent_run first: most runs are already explained.",
    inputSchema: strict({ runId: { type: "string", description: "The run's ID." } }, ["runId"]),
    scope: "mcp:decide",
    readOnly: false,
    feature: AGENTS,
    async run(ctx, input) {
      const i = parse(z.object({ runId: uuid }).strict(), input);
      if (!i) return invalid;
      return attempt(async () => {
        const r = await explainAgentRun(ctx, i.runId);
        const run = await getRun(ctx, i.runId);
        return {
          explained: r.explained,
          explanation: r.explained ? run.explanation : null,
          error: r.explained ? null : (run.explanationError ?? "The run could not be explained."),
        };
      });
    },
  },
];

const businessTools: McpTool[] = ASSISTANT_TOOLS.map((t) => ({
  name: t.definition.name,
  title: t.definition.name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
  description: t.definition.description ?? "",
  inputSchema: t.definition.input_schema as Record<string, unknown>,
  scope: "mcp:read" as const,
  readOnly: true,
  async run(ctx: TenantContext, input: unknown): Promise<McpToolResult> {
    const r = await runTool(ctx, t.definition.name, input);
    if (!r.ok) return { ok: false, error: r.error };
    return {
      ok: true,
      data: {
        data: r.output.data,
        // Pages in the app behind the figures.
        sources: r.output.sources.map((s) => ({
          label: s.label,
          path: `/o/${ctx.organizationSlug}${s.href}`,
        })),
      },
    };
  },
}));

export const MCP_TOOLS: readonly McpTool[] = [...businessTools, ...agentTools];

/** The tools a key may call: its scopes and the organization's module switches. */
export function toolsFor(ctx: TenantContext, scopes: readonly string[]): McpTool[] {
  return MCP_TOOLS.filter(
    (t) => scopes.includes(t.scope) && (!t.feature || featureOn(ctx, t.feature)),
  );
}
