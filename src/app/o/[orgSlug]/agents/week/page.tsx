import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { agentsBriefing } from "@/modules/agents/briefing";
import { weekOverview } from "@/modules/agents/digest";
import { weekStartOf } from "@/modules/agents/digest-rules";
import { agentControls, canSeeAgents } from "@/modules/agents/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** One week of agent work: figures per agent, runs and proposals (ADR-158). */
export default async function AgentWeekPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/week">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  // Weeks start on the organization's chosen day (ADR-173).
  const { weekStart } = await agentControls(ctx);
  const thisWeek = weekStartOf(businessDate(ctx.timeZone), weekStart);
  const asked = typeof sp.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? sp.week : null;
  // Last full week by default, as in the weekly summary; never a future week.
  const monday = asked && asked <= thisWeek ? asked : addDays(thisWeek, -7);
  const [t, format, week, now] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    weekOverview(ctx, monday),
    // What needs this person now, as in the weekly summary (ADR-195).
    agentsBriefing(ctx, { days: 7 }),
  ]);
  const base = `/o/${orgSlug}`;
  const n = (v: number) => format.number(v);
  const when = (d: Date) =>
    format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone });
  // The Changes page's shortest period that reaches back to this week (ADR-267).
  const today = businessDate(ctx.timeZone);
  const changesDays = [7, 30, 90].find((d) => addDays(today, -d + 1) <= week.from) ?? 90;
  const prev = addDays(week.from, -7);
  const next = addDays(week.from, 7);
  return (
    <>
      <PageHeader
        title={t("weekTitle")}
        description={t("weekRange", { from: week.from, to: week.to })}
      />
      <div className="mb-4 flex flex-wrap gap-3 text-sm">
        <Link className="text-primary underline" href={`${base}/agents/week?week=${prev}`}>
          {t("weekPrevious")}
        </Link>
        {next <= thisWeek ? (
          <Link className="text-primary underline" href={`${base}/agents/week?week=${next}`}>
            {t("weekNext")}
          </Link>
        ) : null}
        {week.setupChanges ? (
          <Link
            className="text-primary underline"
            data-testid="week-setup-changes"
            href={`${base}/agents/changes?days=${changesDays}`}
          >
            {t("weekSetupChanges", { count: week.setupChanges })}
          </Link>
        ) : null}
      </div>
      <div className="space-y-6">
        <Card title={t("weekNow")}>
          <div className="grid gap-4 text-sm sm:grid-cols-3" data-testid="week-now">
            <div>
              <p className="font-medium">
                <Link className="text-primary underline" href={`${base}/agents/inbox`}>
                  {t("weekNowWaiting", { count: now.needsYou.waiting })}
                </Link>
              </p>
              <ul className="mt-1 space-y-1">
                {now.needsYou.oldest.slice(0, 5).map((p, i) => (
                  <li key={i}>
                    {p.title}{" "}
                    <span className="text-muted text-xs">
                      {t("weekNowWaitedHours", { hours: p.waitingHours })}
                    </span>
                    {p.lastNote ? (
                      <span className="text-muted block text-xs">
                        {t("weekNowLastNote", { note: p.lastNote })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {now.needsYou.overdue ? (
                <div className="mt-2" data-testid="week-now-overdue">
                  <p className="font-medium">
                    {t("weekNowOverdue", { count: now.needsYou.overdue })}
                  </p>
                  <ul className="mt-1 space-y-1 text-xs">
                    {now.needsYou.overdueByAgent.map((a) => (
                      <li key={a.agent}>
                        {t("weekNowOverdueAgent", {
                          agent: t(`kinds.${a.agent}.name`),
                          count: a.count,
                          hours: a.oldestHours,
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {now.needsYou.snoozed ? (
                <p className="text-muted mt-2 text-xs">
                  <Link className="underline" href={`${base}/agents/inbox?status=OPEN&snoozed=1`}>
                    {t("weekNowSnoozed", { count: now.needsYou.snoozed })}
                  </Link>
                </p>
              ) : null}
              {now.needsYou.closedUndecided ? (
                <p className="text-muted mt-1 text-xs">
                  <Link className="underline" href={`${base}/agents/inbox?status=EXPIRED`}>
                    {t("weekNowClosed", { count: now.needsYou.closedUndecided })}
                  </Link>
                </p>
              ) : null}
            </div>
            <div>
              <p className="font-medium">
                <Link
                  className="text-primary underline"
                  href={`${base}/agents/inbox?status=SCHEDULED`}
                >
                  {t("weekNowScheduled", { count: now.agentWillDo.scheduled })}
                </Link>
              </p>
              <ul className="mt-1 space-y-1">
                {now.agentWillDo.next.slice(0, 5).map((p, i) => (
                  <li key={i}>
                    {p.title}{" "}
                    {p.at ? (
                      <span className="text-muted text-xs">
                        {t("weekNowAt", { when: when(p.at) })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-medium">
                <Link className="text-primary underline" href={`${base}/agents/overview`}>
                  {t("weekNowProblems", { count: now.problems.length })}
                </Link>
              </p>
              <ul className="mt-1 space-y-1">
                {now.problems.map((p) => (
                  <li key={p.agent}>
                    {t(`kinds.${p.agent}.name`)}:{" "}
                    {p.issues.map((x) => t(`health.${x}`)).join(" · ")}
                  </li>
                ))}
              </ul>
            </div>
            {now.needsSetup?.length ? (
              <div data-testid="week-needs-setup">
                <p className="font-medium">
                  <Link className="text-primary underline" href={`${base}/agents/setup`}>
                    {t("weekNowSetup", { count: now.needsSetup.length })}
                  </Link>
                </p>
                <ul className="mt-1 space-y-1">
                  {now.needsSetup.map((a) => (
                    <li key={a.agent}>
                      {t(`kinds.${a.agent}.name`)}:{" "}
                      {a.missing.map((k) => t(`setupChecks.${k}.label`)).join(", ")}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {now.dataQuality?.total ? (
              <div data-testid="week-data-gaps">
                <p className="font-medium">
                  <Link className="text-primary underline" href={`${base}/agents/runs`}>
                    {t("weekNowDataGaps", { count: now.dataQuality.total })}
                  </Link>
                </p>
                <p className="text-muted">
                  {t("weekNowDataGapsDetail", {
                    price: now.dataQuality.noSupplierPrice,
                    units: now.dataQuality.unitsNotConvertible,
                    allergens: now.dataQuality.noAllergens,
                    category: now.dataQuality.noCategory,
                    duplicates: now.dataQuality.duplicateGroups,
                  })}
                </p>
              </div>
            ) : null}
          </div>
        </Card>
        <Card title={t("weekByAgent")}>
          <Table label={t("weekByAgent")}>
            <thead>
              <tr>
                <Th>{t("weekAgent")}</Th>
                <Th>{t("perfRuns")}</Th>
                <Th>{t("weekCritical")}</Th>
                <Th>{t("perfProposals")}</Th>
                <Th>{t("perfApproved")}</Th>
                <Th>{t("perfRejected")}</Th>
                <Th>{t("perfActed")}</Th>
              </tr>
            </thead>
            <tbody>
              {week.agents.map((a) => (
                <tr key={a.kind} data-testid={`week-${a.kind}`}>
                  <Td>{t(`kinds.${a.kind}.name`)}</Td>
                  <Td className="tabular-nums">
                    {n(a.figures.runs)}
                    {a.figures.failedRuns
                      ? ` (+${n(a.figures.failedRuns)} ${t("perfFailed")})`
                      : ""}
                  </Td>
                  <Td className="tabular-nums">{n(a.figures.critical)}</Td>
                  <Td className="tabular-nums">{n(a.figures.proposals)}</Td>
                  <Td className="tabular-nums">{n(a.figures.approved)}</Td>
                  <Td className="tabular-nums">{n(a.figures.rejected)}</Td>
                  <Td className="tabular-nums">{n(a.figures.acted)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="text-muted mt-2 text-xs">{t("weekNote")}</p>
        </Card>
        <Card title={t("weekRuns")}>
          {week.runs.length === 0 ? (
            <EmptyState title={t("weekNoRuns")} />
          ) : (
            <ul className="divide-border divide-y text-sm" data-testid="week-runs">
              {week.runs.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <Link className="text-primary underline" href={`${base}/agents/runs/${r.id}`}>
                    {t(`kinds.${r.kind}.name`)} · {when(r.startedAt)}
                  </Link>
                  <span className="flex items-center gap-2">
                    <Badge
                      tone={
                        r.status === "SUCCEEDED"
                          ? "success"
                          : r.status === "FAILED"
                            ? "danger"
                            : "neutral"
                      }
                    >
                      {t(`status.${r.status as "SUCCEEDED"}`)}
                    </Badge>
                    {t("weekRunCounts", { findings: r.findings, proposals: r.proposals })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title={t("weekProposals")}>
          {week.proposals.length === 0 ? (
            <EmptyState title={t("weekNoProposals")} />
          ) : (
            <ul className="divide-border divide-y text-sm" data-testid="week-proposals">
              {week.proposals.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    {p.title}
                    <span className="text-muted">
                      {" "}
                      · {t(`kinds.${p.agent}.name`)} · {when(p.createdAt)}
                    </span>
                  </span>
                  <Link
                    className="text-primary underline"
                    href={`${base}/agents/inbox?status=${p.status}`}
                  >
                    {p.actedByAgent ? t("actedByAgent") : t(`proposalStatus.${p.status as "OPEN"}`)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
