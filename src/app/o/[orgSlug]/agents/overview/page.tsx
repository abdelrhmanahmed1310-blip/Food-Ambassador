import Link from "next/link";
import { shareLabel, shareOfLimit } from "@/modules/agents/usage-share";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { goLiveStatus } from "@/modules/agents/go-live";
import { agentReadiness } from "@/modules/agents/readiness";
import { hasPermission } from "@/modules/access/authorize";
import { agentsOverview } from "@/modules/agents/overview";
import { canSeeAgents } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Every agent on one page: status, last run, what waits, this month (ADR-180). */
export default async function AgentsOverviewPage({
  params,
}: PageProps<"/o/[orgSlug]/agents/overview">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  const [t, format, o] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    agentsOverview(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const n = (v: number) => format.number(v);
  const when = (d: Date) =>
    format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone });
  const ofLimit = (used: number, limit: number | null) =>
    limit === null ? n(used) : t("ofLimit", { used: n(used), limit: n(limit) });
  const manager = hasPermission(ctx.grants, "org.settings.manage");
  // Agents that still need data, settings or access (ADR-243, ADR-244).
  const setup = manager
    ? new Map((await agentReadiness(ctx)).map((r) => [r.kind, r.ready]))
    : new Map<string, boolean>();
  // A new organization's set-up while the go-live agent is on (ADR-288).
  const goLive = await goLiveStatus(ctx);
  const tiles: Array<{ label: string; value: string; href?: string; accent?: boolean }> = [
    {
      label: t("tileWaiting"),
      value: n(o.waiting),
      href: `${base}/agents/inbox`,
      accent: o.waiting > 0,
    },
    {
      label: t("tileScheduled"),
      value: n(o.scheduled),
      href: `${base}/agents/inbox?status=SCHEDULED`,
    },
    {
      label: t("tileActions"),
      value: o.actionsPausedAt ? t("tileActionsPaused") : t("tileActionsOn"),
    },
    ...(o.usage
      ? [
          {
            label: t("tileAiTokens"),
            value: ofLimit(o.usage.aiTokens.used, o.usage.aiTokens.limit),
          },
          {
            label: t("tileAgentActions"),
            value: ofLimit(o.usage.agentActions.used, o.usage.agentActions.limit),
          },
          { label: t("tileAgentDays"), value: n(o.usage.agentDays) },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader title={t("overviewTitle")} description={t("overviewIntro")} />
      <div className="space-y-6">
        {goLive ? (
          <Card title={t("kinds.GO_LIVE.name")}>
            <div className="space-y-2 text-sm" data-testid="go-live-progress">
              <p className="font-medium">
                {goLive.ready
                  ? t("findings.GO_LIVE_READY", { total: goLive.total })
                  : t("findings.GO_LIVE_PROGRESS", { done: goLive.done, total: goLive.total })}
              </p>
              {goLive.next.length ? (
                <ol className="list-decimal space-y-1 ps-5">
                  {goLive.next.map((s) => (
                    <li key={s.step}>
                      <Link href={`${base}/${s.link}`} className="text-primary hover:underline">
                        {t("findings.GO_LIVE_STEP_MISSING", {
                          step: s.step,
                          count: goLive.steps.find((x) => x.step === s.step)?.count ?? 0,
                        })}
                      </Link>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          </Card>
        ) : null}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="agents-tiles">
          {tiles.map((k) => {
            const body = (
              <>
                <p
                  className={`text-xs font-medium ${k.accent ? "text-primary-foreground/85" : "text-muted"}`}
                >
                  {k.label}
                </p>
                <p className="ltr-value mt-2 text-2xl font-bold tabular-nums">{k.value}</p>
              </>
            );
            const cls = `block rounded-xl border p-4 shadow-sm ${k.accent ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`;
            return k.href ? (
              <Link key={k.label} href={k.href} className={`${cls} hover:shadow`}>
                {body}
              </Link>
            ) : (
              <div key={k.label} className={cls}>
                {body}
              </div>
            );
          })}
        </div>
        <Card title={t("overviewAgents")}>
          <Table label={t("overviewAgents")}>
            <thead>
              <tr>
                <Th>{t("weekAgent")}</Th>
                <Th>{t("overviewStatus")}</Th>
                <Th>{t("overviewLastRun")}</Th>
                <Th>{t("overviewWaiting")}</Th>
                <Th>{t("overviewMonth")}</Th>
                <Th>{t("perfTokens")}</Th>
                {manager ? <Th>{t("overviewAgentDays")}</Th> : null}
                {manager && o.usage ? <Th>{t("overviewShare")}</Th> : null}
              </tr>
            </thead>
            <tbody data-testid="agents-overview">
              {o.agents.map((a) => (
                <tr key={a.kind}>
                  <Td>
                    <span className="font-medium">{t(`kinds.${a.kind}.name`)}</span>
                    <div className="text-xs">
                      <Link
                        href={`${base}/agents/runs`}
                        className="text-primary me-2 hover:underline"
                      >
                        {t("overviewRuns")}
                      </Link>
                      <Link
                        href={`${base}/agents/inbox`}
                        className="text-primary me-2 hover:underline"
                      >
                        {t("overviewInbox")}
                      </Link>
                      {manager ? (
                        <Link href={`${base}/agents`} className="text-primary hover:underline">
                          {t("overviewSettings")}
                        </Link>
                      ) : null}
                    </div>
                  </Td>
                  <Td>
                    {a.enabled ? (
                      <Badge tone="success">{t("on")}</Badge>
                    ) : (
                      <Badge tone="neutral">{t("off")}</Badge>
                    )}
                    {setup.get(a.kind) === false ? (
                      <div className="mt-1" data-testid={`setup-badge-${a.kind}`}>
                        <Link href={`${base}/agents/setup`}>
                          <Badge tone="warning">{t("setupNotReady")}</Badge>
                        </Link>
                      </div>
                    ) : null}
                    {a.health.map((h) => (
                      <div key={h} className="mt-1">
                        <Badge tone="danger">{t(`health.${h}`)}</Badge>
                      </div>
                    ))}
                    {a.branchHealth.flatMap((b) =>
                      b.issues.map((h) => (
                        <div key={`${b.code}:${h}`} className="mt-1" data-testid="branch-health">
                          <Badge tone="danger">
                            {t("healthBranch", { branch: b.code, issue: t(`health.${h}`) })}
                          </Badge>
                        </div>
                      )),
                    )}
                    {a.enabled ? (
                      <div className="text-muted mt-1 text-xs">
                        {t(`autonomy.${a.kind}.${a.autonomy}` as "autonomy.REPLENISHMENT.SUGGEST")}
                      </div>
                    ) : null}
                  </Td>
                  <Td>
                    {a.lastRun ? (
                      <Link
                        href={`${base}/agents/runs/${a.lastRun.id}`}
                        className="hover:underline"
                      >
                        <Badge
                          tone={
                            a.lastRun.status === "FAILED"
                              ? "danger"
                              : a.lastRun.status === "RUNNING"
                                ? "warning"
                                : "success"
                          }
                        >
                          {t(`status.${a.lastRun.status as "SUCCEEDED"}`)}
                        </Badge>{" "}
                        <span className="text-xs">{when(a.lastRun.startedAt)}</span>
                      </Link>
                    ) : (
                      <span className="text-muted text-xs">{t("overviewNoRun")}</span>
                    )}
                  </Td>
                  <Td className="tabular-nums">{n(a.waiting)}</Td>
                  <Td className="text-xs">
                    {a.month
                      ? t("overviewMonthLine", {
                          runs: a.month.runs,
                          failed: a.month.failedRuns,
                          approved: a.month.approved,
                          rejected: a.month.rejected,
                          acted: a.month.acted,
                        })
                      : "—"}
                  </Td>
                  <Td className="tabular-nums">{a.month ? n(a.month.aiTokens) : "—"}</Td>
                  {manager ? <Td className="tabular-nums">{n(a.agentDays ?? 0)}</Td> : null}
                  {manager && o.usage ? (
                    <Td className="text-xs tabular-nums">
                      {(() => {
                        // This agent's part of the month's limits (ADR-200).
                        const tokens = a.month?.aiTokens ?? 0;
                        const acted = a.month?.acted ?? 0;
                        const tk = shareLabel(shareOfLimit(tokens, o.usage.aiTokens.limit), tokens);
                        const ac = shareLabel(
                          shareOfLimit(acted, o.usage.agentActions.limit),
                          acted,
                        );
                        return (
                          <div data-testid={`share-${a.kind}`}>
                            <div>
                              {tk === null
                                ? t("shareTokensNoLimit")
                                : t("shareTokens", { percent: tk })}
                            </div>
                            <div>
                              {ac === null
                                ? t("shareActionsNoLimit")
                                : t("shareActions", { percent: ac })}
                            </div>
                          </div>
                        );
                      })()}
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
        {o.workload && (o.workload.people.length || o.workload.unassigned) ? (
          <Card title={t("workloadTitle")}>
            <p className="text-muted mb-3 text-sm">
              {t("workloadUnassigned", { count: o.workload.unassigned })}
            </p>
            {o.workload.people.length ? (
              <Table label={t("workloadTitle")}>
                <thead>
                  <tr>
                    <Th>{t("workloadPerson")}</Th>
                    <Th>{t("workloadHanded")}</Th>
                    <Th>{t("workloadOverdue")}</Th>
                    <Th>{t("workloadOldest")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {o.workload.people.map((p) => (
                    <tr key={p.userId} data-testid="workload-row">
                      <Td>{p.userId === ctx.userId ? t("workloadYou") : p.name}</Td>
                      <Td className="tabular-nums">{n(p.count)}</Td>
                      <Td className="tabular-nums">
                        {p.overdue ? <Badge tone="warning">{n(p.overdue)}</Badge> : "0"}
                      </Td>
                      <Td className="tabular-nums">
                        {t("weekNowWaitedHours", { hours: p.oldestHours })}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
          </Card>
        ) : null}
      </div>
    </>
  );
}
