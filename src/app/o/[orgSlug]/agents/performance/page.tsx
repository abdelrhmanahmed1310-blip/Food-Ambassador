import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { ActionForm, CheckboxField, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { DecisionsChart } from "@/components/agents/decisions-chart";
import { hasPermission } from "@/modules/access/authorize";
import { agentPerformance } from "@/modules/agents/performance";
import {
  READINESS_APPROVAL_PERCENT,
  READINESS_MIN_DECISIONS,
  withinHoursPercent,
} from "@/modules/agents/performance-rules";
import { canSeeAgents } from "@/modules/agents/service";
import { agentTrustSteps } from "@/modules/agents/trust";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { applyLimitAction, changeTrustAction, setValueTargetsAction } from "../actions";
import { agentLimitSuggestions } from "@/modules/agents/limit-suggestions";
import { agentOutcomes } from "@/modules/agents/outcomes-report";
import { photoAccuracy } from "@/modules/agents/photo-accuracy";
import { agentValue } from "@/modules/agents/value-report";
import { valueTargetProgress, valueTargets } from "@/modules/agents/value-targets";
import { moneyFormatters } from "@/server/inventory-view";

/** How each agent did, month by month, from what was recorded (ADR-150). */
export default async function AgentPerformancePage({
  params,
}: PageProps<"/o/[orgSlug]/agents/performance">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  const [t, format, agents] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    agentPerformance(ctx),
  ]);
  // Owners can let an agent act from its record, or take it back (ADR-151).
  const manager = hasPermission(ctx.grants, "org.settings.manage");
  const trust = manager
    ? await agentTrustSteps(ctx, new Map(agents.map((a) => [a.kind, a.readiness])))
    : [];
  // Limits suggested from approval history, for settings managers (ADR-176).
  const suggestions = manager ? await agentLimitSuggestions(ctx) : [];
  // What happened after approval (ADR-245), for settings managers.
  const outcomes = manager ? await agentOutcomes(ctx) : [];
  // How documents read from photos held up (ADR-289), for settings managers; newest first.
  const photos = manager ? await photoAccuracy(ctx) : null;
  const photoMonths = (photos?.months ?? [])
    .filter((m) => m.invoices.read || m.counts.sheets)
    .reverse();
  // What the agents found or saved, month by month (ADR-252), newest first.
  const value = (await agentValue(ctx, 6)).months.filter((m) => m.total.length).reverse();
  const moneyOf = await moneyFormatters();
  // Monthly targets (ADR-261): progress for those who see the whole organization; set by managers.
  const [progress, targets] = await Promise.all([
    valueTargetProgress(ctx),
    manager ? valueTargets(ctx) : Promise.resolve([]),
  ]);
  const valueLine = (l: (typeof value)[number]["total"][number]) =>
    t(`valueMetrics.${l.metric}`, { count: l.count }) +
    (l.amounts.length
      ? ` — ${l.amounts.map((a) => moneyOf(a.currency).money(a.amount)).join(" + ")}`
      : "");
  const followed = outcomes.filter((o) => o.done + o.inProgress + o.stopped > 0);
  const n = (v: number) => format.number(v);
  const tone = { READY: "success", MIXED: "warning", TOO_FEW: "neutral" } as const;
  return (
    <>
      <PageHeader
        title={t("performanceTitle")}
        description={t("performanceIntro")}
        actions={
          <>
            <a
              href={`/o/${orgSlug}/agents/performance/export`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceCsv")}
            </a>
            <a
              href={`/o/${orgSlug}/agents/performance/export?format=xlsx`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceXlsx")}
            </a>
          </>
        }
      />
      <div className="space-y-6">
        <Alert tone="info">
          {t("readinessRule", {
            min: READINESS_MIN_DECISIONS,
            percent: READINESS_APPROVAL_PERCENT,
          })}
        </Alert>
        <Card title={t("valueTitle")}>
          <div className="space-y-3" data-testid="agent-value">
            <p className="text-muted text-sm">{t("valueIntro")}</p>
            {progress.length ? (
              <div data-testid="value-targets">
                <p className="text-sm font-medium">{t("valueTargetsTitle")}</p>
                <ul className="mt-1 space-y-2 text-sm">
                  {progress.map((p) => (
                    <li key={p.agent} data-testid={`value-target-${p.agent}`}>
                      <p className="font-medium">{t(`kinds.${p.agent}.name`)}</p>
                      {p.target !== null && p.achieved !== null && p.percent !== null ? (
                        <>
                          <p>
                            {t("valueTargetLine", {
                              achieved: moneyOf(p.currency).money(p.achieved),
                              target: moneyOf(p.currency).money(p.target),
                              percent: p.percent,
                            })}
                            {p.met ? (
                              <>
                                {" "}
                                <Badge tone="success">{t("valueTargetMet")}</Badge>
                              </>
                            ) : null}
                          </p>
                          <div
                            className="bg-surface-muted mt-1 h-2 rounded-full"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.min(p.percent, 100)}
                            aria-label={t(`kinds.${p.agent}.name`)}
                          >
                            <div
                              className="bg-primary h-2 rounded-full"
                              style={{ width: `${Math.min(p.percent, 100)}%` }}
                            />
                          </div>
                        </>
                      ) : null}
                      {p.byBranch.length ? (
                        <details
                          className="mt-1"
                          open={p.target === null}
                          data-testid={`value-target-branches-${p.agent}`}
                        >
                          <summary className="text-primary cursor-pointer text-xs">
                            {t("valueTargetBranches")}
                          </summary>
                          <ul className="mt-1 space-y-1">
                            {p.byBranch.map((b) => (
                              <li key={b.branchId}>
                                <span className="font-medium">{b.branch}</span>:{" "}
                                {b.achieved !== null && b.percent !== null
                                  ? t("valueTargetBranchLine", {
                                      achieved: moneyOf(p.currency).money(b.achieved),
                                      target: moneyOf(p.currency).money(b.target),
                                      percent: b.percent,
                                      share: b.salesShare,
                                    })
                                  : t("valueTargetBranchShare", {
                                      target: moneyOf(p.currency).money(b.target),
                                      share: b.salesShare,
                                    })}
                              </li>
                            ))}
                          </ul>
                          <p className="text-muted mt-1 text-xs">{t("valueTargetBranchesHint")}</p>
                        </details>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {value.length ? (
              <ul className="space-y-3 text-sm">
                {value.map((m) => (
                  <li key={m.month} data-testid={`value-${m.month}`}>
                    <p className="font-medium">{m.month}</p>
                    <ul className="ms-4 list-disc">
                      {m.total.map((l) => (
                        <li key={l.metric}>{valueLine(l)}</li>
                      ))}
                    </ul>
                    {m.byBranch.length > 1 ? (
                      <details className="ms-4 mt-1" data-testid={`value-branches-${m.month}`}>
                        <summary className="text-primary cursor-pointer text-xs">
                          {t("valueByBranch")}
                        </summary>
                        <ul className="mt-1 space-y-1">
                          {m.byBranch.map((b) => (
                            <li key={b.branchId ?? "org"}>
                              <span className="font-medium">
                                {b.branch ?? t("valueOrganization")}
                              </span>
                              : {b.lines.map((l) => valueLine(l)).join(" · ")}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">{t("valueNone")}</p>
            )}
            {manager && targets.length ? (
              <details data-testid="value-targets-form">
                <summary className="text-primary cursor-pointer text-sm">
                  {t("valueTargetsSet")}
                </summary>
                <ActionForm
                  action={setValueTargetsAction.bind(null, orgSlug)}
                  submitLabel={t("save")}
                  pendingLabel={t("saving")}
                  submitVariant="secondary"
                  className="mt-2 space-y-2"
                >
                  <p className="text-muted text-xs">
                    {t("valueTargetsHint", { currency: ctx.baseCurrency })}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {targets.map((x) => (
                      <TextField
                        key={x.agent}
                        name={x.agent}
                        label={t(`kinds.${x.agent}.name`)}
                        defaultValue={x.monthlyAmount ?? ""}
                        inputMode="decimal"
                        dir="ltr"
                      />
                    ))}
                  </div>
                </ActionForm>
              </details>
            ) : null}
          </div>
        </Card>
        {photos ? (
          <Card title={t("photoTitle")}>
            <div className="space-y-3" data-testid="photo-accuracy">
              <p className="text-muted text-sm">{t("photoIntro")}</p>
              {photoMonths.length ? (
                <Table label={t("photoTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("photoMonth")}</Th>
                      <Th>{t("photoInvoices")}</Th>
                      <Th>{t("photoKept")}</Th>
                      <Th>{t("photoCounts")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {photoMonths.map((m) => (
                      <tr key={m.month}>
                        <Td className="ltr-value">{m.month}</Td>
                        <Td>
                          {t("photoInvoiceLine", {
                            read: m.invoices.read,
                            checked: m.invoices.invoices,
                            waiting: m.invoices.waiting,
                          })}
                        </Td>
                        <Td>
                          {m.invoices.keptPercent === null
                            ? "—"
                            : t("photoKeptLine", {
                                percent: m.invoices.keptPercent,
                                corrected: m.invoices.corrected,
                                removed: m.invoices.removed,
                                added: m.invoices.addedByHand,
                                notFilled: m.invoices.notFilled,
                                headers: m.invoices.headersCorrected,
                              })}
                        </Td>
                        <Td>
                          {m.counts.sheets
                            ? t("photoCountLine", {
                                sheets: m.counts.sheets,
                                read: m.counts.read,
                                filled: m.counts.filled,
                                left: m.counts.left,
                              })
                            : "—"}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="text-muted text-sm">{t("photoNone")}</p>
              )}
              {photos.suppliers.length ? (
                <div>
                  <p className="text-sm font-medium">{t("photoBySupplier")}</p>
                  <ul className="mt-1 space-y-1 text-sm">
                    {photos.suppliers.map((x) => (
                      <li key={x.supplier} data-testid={`photo-supplier-${x.supplier}`}>
                        <span className="ltr-value">{x.supplier}</span>:{" "}
                        {x.keptPercent === null
                          ? "—"
                          : t("photoKeptLine", {
                              percent: x.keptPercent,
                              corrected: x.corrected,
                              removed: x.removed,
                              added: x.addedByHand,
                              notFilled: x.notFilled,
                              headers: x.headersCorrected,
                            })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </Card>
        ) : null}
        {manager ? (
          <Card title={t("outcomesTitle")}>
            <div className="space-y-3" data-testid="outcomes">
              <p className="text-muted text-sm">{t("outcomesIntro")}</p>
              {followed.length ? (
                <Table label={t("outcomesTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("agent")}</Th>
                      <Th>{t("outcomesDone")}</Th>
                      <Th>{t("outcomesInProgress")}</Th>
                      <Th>{t("outcomesStopped")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {followed.map((o) => (
                      <tr key={o.kind} data-testid={`outcomes-${o.kind}`}>
                        <Td>{t(`kinds.${o.kind}.name`)}</Td>
                        <Td className="tabular-nums">{n(o.done)}</Td>
                        <Td className="tabular-nums">{n(o.inProgress)}</Td>
                        <Td className="tabular-nums">{n(o.stopped)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <p className="text-sm">{t("outcomesNone")}</p>
              )}
            </div>
          </Card>
        ) : null}
        {agents.map((a) => (
          <Card key={a.kind} title={t(`kinds.${a.kind}.name`)}>
            <div className="space-y-3" data-testid={`performance-${a.kind}`}>
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone={tone[a.readiness]}>{t(`readiness.${a.readiness}`)}</Badge>
                {a.approvalPercent === null
                  ? t("noDecisions")
                  : t("approvalRate", {
                      percent: a.approvalPercent,
                      approved: a.totals.approved,
                      rejected: a.totals.rejected,
                    })}
              </p>
              {a.rejectionReasons.length ? (
                <p className="text-sm" data-testid={`reasons-${a.kind}`}>
                  <span className="font-medium">{t("topReasons")}</span>{" "}
                  {a.rejectionReasons
                    .map((r) => `${t(`rejectionReasons.${r.reason}`)} (${n(r.count)})`)
                    .join(" · ")}
                </p>
              ) : null}
              {a.rejectionReasons.length ? (
                <details data-testid={`reason-trend-${a.kind}`}>
                  <summary className="cursor-pointer text-sm font-medium">
                    {t("reasonTrend")}
                  </summary>
                  <Table label={t("reasonTrend")}>
                    <thead>
                      <tr>
                        <Th>{t("rejectReason")}</Th>
                        {a.reasonsByMonth.map((m) => (
                          <Th key={m.month}>
                            <span className="ltr-value">{m.month}</span>
                          </Th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {a.rejectionReasons.map((r) => (
                        <tr key={r.reason}>
                          <Td>{t(`rejectionReasons.${r.reason}`)}</Td>
                          {a.reasonsByMonth.map((m) => (
                            <Td key={m.month} className="tabular-nums">
                              {n(m.reasons.find((x) => x.reason === r.reason)?.count ?? 0)}
                            </Td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </details>
              ) : null}
              <DecisionsChart
                months={a.months.map((m) => ({
                  month: m.month,
                  approved: m.approved,
                  rejected: m.rejected,
                  acted: m.actedByAgent,
                }))}
                label={t("decisionsChart")}
                names={{
                  approved: t("perfApproved"),
                  rejected: t("perfRejected"),
                  acted: t("perfActed"),
                }}
                formatNumber={n}
              />
              <Table label={t(`kinds.${a.kind}.name`)}>
                <thead>
                  <tr>
                    <Th>{t("perfMonth")}</Th>
                    <Th>{t("perfRuns")}</Th>
                    <Th>{t("perfFindings")}</Th>
                    <Th>{t("perfProposals")}</Th>
                    <Th>{t("perfApproved")}</Th>
                    <Th>{t("perfRejected")}</Th>
                    <Th>{t("perfActed")}</Th>
                    <Th>{t("perfStopped")}</Th>
                    <Th>{t("perfFollowUps")}</Th>
                    <Th>{t("perfDecisionHours")}</Th>
                    <Th>{t("perfWithinHours")}</Th>
                    <Th>{t("perfTokens")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {a.months.map((m) => (
                    <tr key={m.month}>
                      <Td className="ltr-value">{m.month}</Td>
                      <Td className="tabular-nums">
                        {n(m.runs)}
                        {m.failedRuns ? ` (+${n(m.failedRuns)} ${t("perfFailed")})` : ""}
                      </Td>
                      <Td className="tabular-nums">
                        {m.findings.CRITICAL ? (
                          <span className="text-danger">{n(m.findings.CRITICAL)} · </span>
                        ) : null}
                        {n(m.findings.WARNING)} · {n(m.findings.INFO)}
                      </Td>
                      <Td className="tabular-nums">{n(m.proposals)}</Td>
                      <Td className="tabular-nums">{n(m.approved)}</Td>
                      <Td className="tabular-nums">{n(m.rejected)}</Td>
                      <Td className="tabular-nums">{n(m.actedByAgent)}</Td>
                      <Td className="tabular-nums">{n(m.stopped)}</Td>
                      <Td className="tabular-nums">{n(m.followUpsTaken)}</Td>
                      <Td className="tabular-nums">
                        {m.medianDecisionHours === null ? "—" : n(m.medianDecisionHours)}
                      </Td>
                      <Td className="tabular-nums">
                        {(() => {
                          // Decided within the reminder hours (ADR-230).
                          const pct = withinHoursPercent(m.decidedWithinHours, m.decisionsTimed);
                          return pct === null ? "—" : `${pct}%`;
                        })()}
                      </Td>
                      <Td className="tabular-nums">{n(m.aiTokens)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {(() => {
                const s = suggestions.find((x) => x.agent === a.kind);
                if (!s) return null;
                return (
                  <div
                    className="border-border space-y-2 border-t pt-3"
                    data-testid={`limit-suggestion-${a.kind}`}
                  >
                    <h3 className="text-sm font-semibold">{t("limitSuggestionTitle")}</h3>
                    <p className="text-sm">
                      {t(`limitSuggestion.${s.setting}`, {
                        suggested: s.suggested,
                        current: s.current,
                      })}
                    </p>
                    <p className="text-muted text-xs">
                      {t("limitSuggestionBasis", {
                        approved: s.approved,
                        days: s.windowDays,
                        highest: s.highestApproved,
                        rejected: s.lowestWrongAmount ?? "—",
                      })}
                    </p>
                    <ActionForm
                      action={applyLimitAction.bind(null, orgSlug, a.kind)}
                      submitLabel={t("limitSuggestionApply")}
                      submitVariant="secondary"
                    >
                      <span />
                    </ActionForm>
                  </div>
                );
              })()}
              {(() => {
                const tr = trust.find((x) => x.kind === a.kind);
                if (!tr || (tr.step.step === "NONE" && tr.step.reason === "NOT_OFFERED"))
                  return null;
                return (
                  <div
                    className="border-border space-y-2 border-t pt-3"
                    data-testid={`trust-${a.kind}`}
                  >
                    <h3 className="text-sm font-semibold">{t("trustTitle")}</h3>
                    {tr.autonomy ? (
                      <p className="text-sm">
                        {t("trustNow", { autonomy: t(`autonomy.${a.kind}.${tr.autonomy}`) })}
                      </p>
                    ) : null}
                    {tr.step.step === "NONE" ? (
                      <p className="text-muted text-sm">{t("trustOff")}</p>
                    ) : tr.step.step === "LOWER" ? (
                      <ConfirmActionButton
                        action={changeTrustAction.bind(null, orgSlug, a.kind, "LOWER")}
                        label={t("trustLower")}
                        confirmMessage={t("trustLowerConfirm")}
                        variant="secondary"
                      />
                    ) : (
                      <ActionForm
                        action={changeTrustAction.bind(null, orgSlug, a.kind, "RAISE")}
                        submitLabel={t("trustRaise")}
                        submitVariant="secondary"
                        className="space-y-2"
                      >
                        <p className="text-muted text-xs">
                          {t(
                            tr.step.acknowledgementNeeded ? "trustNotReadyHint" : "trustReadyHint",
                          )}
                        </p>
                        {tr.step.acknowledgementNeeded ? (
                          <CheckboxField name="recordRead" label={t("trustRecordRead")} />
                        ) : null}
                      </ActionForm>
                    )}
                    <Link className="text-primary text-xs underline" href={`/o/${orgSlug}/agents`}>
                      {t("trustLimitsLink")}
                    </Link>
                  </div>
                );
              })()}
            </div>
          </Card>
        ))}
        <p className="text-muted text-xs">{t("perfNote")}</p>
      </div>
    </>
  );
}
