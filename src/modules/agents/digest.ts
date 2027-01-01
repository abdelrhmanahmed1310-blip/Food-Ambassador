import "server-only";
import { emailTransport } from "@/server/email/transport";
import { getEnv } from "@/server/env";
import { logger } from "@/server/logger";
import { valueTargetProgress } from "./value-targets";
import { setupChangesBetween } from "./changelog";
import { weeklyDigestEmail } from "./digest-email";
import { featureOn } from "@/modules/features/access";
import {
  emailRecipientsInTx,
  membersWithGrantsInTx,
  notifyInTx,
} from "@/modules/notifications/service";
import { resolveTenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx, type Tx } from "@/server/db/transactions";
import { addDays } from "@/modules/inventory/rules";
import { digestFor, emptyWeek, weekStartOf, previousWeek, type WeekFigures } from "./digest-rules";
import { AGENT_KINDS, type AgentKindCode } from "./rules";
import { agentsBriefing } from "./briefing";
import { canSeeAgents, canSeeKind } from "./service";
import type { TenantContext } from "@/modules/tenancy/context";
import { forbidden } from "@/server/errors";

/**
 * The weekly agent digest (DECISIONS.md ADR-153): on Monday morning in the
 * organization's time zone, each member who may see agents gets one in-app
 * notification with last week's runs, critical findings, proposals and what
 * people and agents did with them, and from the briefing (ADR-195) what
 * needs them now: proposals waiting and the oldest's hours, actions the
 * agents will take alone, and agents with problems.
 * Only the agents that person may see count; quiet weeks send nothing.
 */

type Row = { kind: string } & Record<string, unknown>;
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** Each agent kind's figures for the days from `from` up to (not including) `until`. */
async function weekFiguresInTx(
  tx: Tx,
  organizationId: string,
  tz: string,
  from: string,
  until: string,
) {
  const runs = await tx.$queryRaw<Row[]>`
    SELECT a."kind"::text AS kind,
      count(*) FILTER (WHERE r."status"::text = 'SUCCEEDED') AS runs,
      count(*) FILTER (WHERE r."status"::text = 'FAILED') AS failed,
      coalesce(sum((SELECT count(*) FROM jsonb_array_elements(r."findings") f
        WHERE f->>'severity' = 'CRITICAL')) FILTER (WHERE r."status"::text = 'SUCCEEDED'), 0) AS critical
    FROM "agent_runs" r JOIN "agents" a ON a."id" = r."agent_id"
    WHERE r."organization_id" = ${organizationId}::uuid
      AND (r."started_at" AT TIME ZONE ${tz})::date >= ${from}::date
      AND (r."started_at" AT TIME ZONE ${tz})::date < ${until}::date
    GROUP BY 1`;
  const proposals = await tx.$queryRaw<Row[]>`
    SELECT a."kind"::text AS kind, count(*) AS made
    FROM "agent_proposals" p JOIN "agents" a ON a."id" = p."agent_id"
    WHERE p."organization_id" = ${organizationId}::uuid AND p."kind" <> 'FOLLOW_UP'
      AND (p."created_at" AT TIME ZONE ${tz})::date >= ${from}::date
      AND (p."created_at" AT TIME ZONE ${tz})::date < ${until}::date
    GROUP BY 1`;
  // Decisions taken during the week, whenever the proposal was made.
  const decided = await tx.$queryRaw<Row[]>`
    SELECT a."kind"::text AS kind,
      count(*) FILTER (WHERE p."status"::text = 'APPROVED' AND NOT p."acted_by_agent") AS approved,
      count(*) FILTER (WHERE p."status"::text = 'REJECTED') AS rejected,
      count(*) FILTER (WHERE p."acted_by_agent") AS acted
    FROM "agent_proposals" p JOIN "agents" a ON a."id" = p."agent_id"
    WHERE p."organization_id" = ${organizationId}::uuid AND p."kind" <> 'FOLLOW_UP'
      AND p."decided_at" IS NOT NULL
      AND (p."decided_at" AT TIME ZONE ${tz})::date >= ${from}::date
      AND (p."decided_at" AT TIME ZONE ${tz})::date < ${until}::date
    GROUP BY 1`;
  const byKind = new Map<AgentKindCode, WeekFigures>();
  const get = (kind: string) => {
    const k = kind as AgentKindCode;
    if (!byKind.has(k)) byKind.set(k, emptyWeek());
    return byKind.get(k)!;
  };
  for (const r of runs) {
    const w = get(r.kind);
    w.runs += n(r.runs);
    w.failedRuns += n(r.failed);
    w.critical += n(r.critical);
  }
  for (const r of proposals) get(r.kind).proposals += n(r.made);
  for (const r of decided) {
    const w = get(r.kind);
    w.approved += n(r.approved);
    w.rejected += n(r.rejected);
    w.acted += n(r.acted);
  }
  return byKind;
}

/** The digest for the week that ended the day before `date`, when `date` starts the organization's week (ADR-173). */
export async function weeklyAgentDigest(organizationId: string, date: string) {
  const org = await withSystemTx((tx) =>
    tx.organization.findUnique({
      where: { id: organizationId },
      select: {
        slug: true,
        name: true,
        status: true,
        timeZone: true,
        disabledFeatures: true,
        billingPlan: { select: { excludedModules: true } },
        agentWeekStart: true,
      },
    }),
  );
  const week = org ? previousWeek(date, org.agentWeekStart) : null;
  if (!org || !week || org.status !== "ACTIVE" || !featureOn(org, "agents.center"))
    return { members: 0, notified: 0, emailed: 0 };
  const tz = org.timeZone;
  const from = week.from;
  const until = addDays(week.to, 1);

  const { byKind, members } = await withTenantTx(organizationId, async (tx) => {
    const agents = await tx.agent.count({ where: { organizationId } });
    if (agents === 0) return { byKind: new Map<AgentKindCode, WeekFigures>(), members: [] };
    const byKind = await weekFiguresInTx(tx, organizationId, tz, from, until);
    return { byKind, members: await membersWithGrantsInTx(tx, organizationId) };
  });

  let notified = 0;
  let emailed = 0;
  for (const m of members) {
    // The same view the person gets in the app: their agents, their proposals.
    const ctx = await withSystemTx((tx) =>
      resolveTenantContext(tx, m.userId, org.slug, `agent-digest:${date}`),
    );
    if (!ctx) continue;
    const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
    if (kinds.length === 0) continue;
    // What needs them now, from the briefing (ADR-192, ADR-195).
    const now = await agentsBriefing(ctx, { days: 7 });
    const waiting = now.needsYou.waiting;
    // The whole organization's targets, for those who see it (ADR-263).
    const targets = (await valueTargetProgress(ctx)).filter((x) => x.met !== null);
    const extra = {
      oldest: now.needsYou.oldest[0]?.waitingHours ?? 0,
      scheduled: now.agentWillDo.scheduled,
      problems: now.problems.length,
      // The backlog (ADR-223).
      overdue: now.needsYou.overdue,
      snoozed: now.needsYou.snoozed,
      closed: now.needsYou.closedUndecided,
      // Still keeping agents from their work (ADR-248).
      setup: now.needsSetup?.length ?? 0,
      dataGaps: now.dataQuality?.total ?? 0,
      // Monthly value targets reached so far (ADR-261).
      targets: targets.length,
      targetsMet: targets.filter((x) => x.met).length,
      // Changes to the agents' setup last week, for settings managers (ADR-267).
      changes: (await setupChangesBetween(ctx, week.from, until)) ?? 0,
      // A new organization's set-up steps still to do, while the go-live agent is on (ADR-288).
      goLiveLeft: now.goLive ? now.goLive.total - now.goLive.done : 0,
    };
    const d =
      digestFor(byKind, kinds, waiting) ??
      (extra.scheduled || extra.problems || extra.setup || extra.dataGaps || extra.goLiveLeft
        ? { ...emptyWeek(), waiting }
        : null);
    if (!d) continue;
    const params = { from: week.from, to: week.to, ...d, ...extra };
    const link = `/agents/week?week=${week.from}`;
    const written = await withTenantTx(organizationId, (tx) =>
      notifyInTx(tx, organizationId, [m.userId], {
        kind: "AGENT_WEEKLY_DIGEST",
        params,
        link,
        dedupeKey: `agent-digest:${week.from}`,
      }),
    );
    notified += written;
    // By email too, for those who asked, once an email provider is connected (ADR-255).
    const transport = emailTransport();
    if (!transport) continue;
    const [to] = await withTenantTx(organizationId, (tx) =>
      emailRecipientsInTx(tx, organizationId, [m.userId], "AGENT_WEEKLY_DIGEST"),
    );
    if (!to) continue;
    // Once a week: with the in-app notice when it is new; with in-app off, the job runs once.
    const inAppOff = await withTenantTx(organizationId, (tx) =>
      tx.notificationPreference.count({
        where: { organizationId, userId: m.userId, kind: "AGENT_WEEKLY_DIGEST", inApp: false },
      }),
    );
    if (written === 0 && inAppOff === 0) continue;
    const mail = weeklyDigestEmail({
      locale: to.locale,
      organization: org.name,
      params,
      link: `${getEnv().APP_URL.replace(/\/+$/, "")}/o/${org.slug}${link}`,
    });
    try {
      await transport.send({ to: to.email, ...mail });
      emailed += 1;
    } catch (error) {
      // An email that fails is logged; the in-app notice stands.
      logger.warn("agent digest email failed", { error: String(error) });
    }
  }
  return { members: members.length, notified, emailed };
}

/**
 * One week of agent work for the Weekly page (ADR-158): the digest figures
 * per agent the person may see, the runs and the proposals made that week.
 */
export async function weekOverview(ctx: TenantContext, date: string) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const tz = ctx.timeZone;
  return withTenantTx(ctx.organizationId, async (tx) => {
    // The organization's week (ADR-173) that `date` falls in.
    const { agentWeekStart } = await tx.organization.findUniqueOrThrow({
      where: { id: ctx.organizationId },
      select: { agentWeekStart: true },
    });
    const from = weekStartOf(date, agentWeekStart);
    const until = addDays(from, 7);
    const byKind = await weekFiguresInTx(tx, ctx.organizationId, tz, from, until);
    const inWeek = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT r."id" FROM "agent_runs" r
      WHERE r."organization_id" = ${ctx.organizationId}::uuid
        AND (r."started_at" AT TIME ZONE ${tz})::date >= ${from}::date
        AND (r."started_at" AT TIME ZONE ${tz})::date < ${until}::date`;
    const proposalIds = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT p."id" FROM "agent_proposals" p
      WHERE p."organization_id" = ${ctx.organizationId}::uuid
        AND (p."created_at" AT TIME ZONE ${tz})::date >= ${from}::date
        AND (p."created_at" AT TIME ZONE ${tz})::date < ${until}::date`;
    const [runs, proposals] = await Promise.all([
      tx.agentRun.findMany({
        where: {
          organizationId: ctx.organizationId,
          id: { in: inWeek.map((r) => r.id) },
          agent: { kind: { in: [...kinds] } },
        },
        orderBy: { startedAt: "desc" },
        take: 200,
        select: {
          id: true,
          status: true,
          startedAt: true,
          findings: true,
          agent: { select: { kind: true } },
          _count: { select: { proposals: true } },
        },
      }),
      tx.agentProposal.findMany({
        where: {
          organizationId: ctx.organizationId,
          id: { in: proposalIds.map((p) => p.id) },
          agent: { kind: { in: [...kinds] } },
        },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: {
          id: true,
          kind: true,
          status: true,
          title: true,
          createdAt: true,
          actedByAgent: true,
          agent: { select: { kind: true } },
        },
      }),
    ]);
    return {
      from,
      to: addDays(from, 6),
      // Changes to the agents' setup that week, for settings managers (ADR-267).
      setupChanges: await setupChangesBetween(ctx, from, until),
      agents: kinds.map((kind) => ({ kind, figures: byKind.get(kind) ?? emptyWeek() })),
      runs: runs.map((r) => ({
        id: r.id,
        kind: r.agent.kind as AgentKindCode,
        status: r.status,
        startedAt: r.startedAt,
        findings: Array.isArray(r.findings) ? r.findings.length : 0,
        proposals: r._count.proposals,
      })),
      proposals: proposals.map((p) => ({
        id: p.id,
        agent: p.agent.kind as AgentKindCode,
        kind: p.kind,
        status: p.status,
        title: p.title,
        createdAt: p.createdAt,
        actedByAgent: p.actedByAgent,
      })),
    };
  });
}
