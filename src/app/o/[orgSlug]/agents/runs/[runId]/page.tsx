import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/forms/fields";
import {
  Alert,
  Badge,
  Card,
  DescriptionList,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { canUseAssistant } from "@/modules/assistant/service";
import { compareWithPreviousRun, getRun, runInvestigations } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import { explainRunAction, followUpAction, investigateAction } from "../../actions";

type Figure = {
  branchId: string;
  code: string;
  name: string;
  orders: number;
  sales: string;
  voids: number;
  refunds: number;
};

/** One agent run in full (ADR-140). */
export default async function AgentRunPage({
  params,
}: PageProps<"/o/[orgSlug]/agents/runs/[runId]">) {
  const { orgSlug, runId } = await params;
  if (!isUuid(runId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const run = await notFoundOnAppError(getRun(ctx, runId));
  const [t, format, locale] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    getLocale(),
  ]);
  const lang = locale === "ar" ? "ar" : "en";
  const explanation = run.explanation ? run.explanation[lang] : null;
  const [investigations, compared] = await Promise.all([
    runInvestigations(ctx, run.id),
    compareWithPreviousRun(ctx, run.id),
  ]);
  // Findings new since the previous run (ADR-260).
  const isNew = new Set(compared.previous ? compared.added.map((f) => f.index) : []);
  const canInvestigate = run.status === "SUCCEEDED" && canUseAssistant(ctx);
  // Seen from some branches, the explanation is for those branches (ADR-214, ADR-216).
  const canExplain = canInvestigate;
  const base = `/o/${orgSlug}`;
  const summary = run.summary as Record<string, unknown>;
  const figures = (summary.figures as Figure[] | undefined) ?? [];
  const tone = { CRITICAL: "danger", WARNING: "warning", INFO: "neutral" } as const;
  return (
    <>
      <PageHeader
        title={`${t(`kinds.${run.agent.kind as "REPLENISHMENT"}.name`)} · ${format.dateTime(run.startedAt, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone })}`}
        actions={
          <Link href={`${base}/agents/runs`} className="text-primary text-sm hover:underline">
            {t("allRuns")}
          </Link>
        }
      />
      <div className="space-y-6">
        {run.status === "FAILED" ? (
          <Alert tone="error">{t("failed", { error: run.error ?? "" })}</Alert>
        ) : null}
        <Card>
          <DescriptionList
            items={[
              { label: t("statusLabel"), value: t(`status.${run.status}`) },
              { label: t("trigger"), value: t(`triggers.${run.trigger}`) },
              {
                label: t("autonomyLabel"),
                value: t(`autonomy.${run.agent.kind as "REPLENISHMENT"}.${run.agent.autonomy}`),
              },
              ...(run.businessDate
                ? [{ label: t("day"), value: run.businessDate.toISOString().slice(0, 10) }]
                : []),
              {
                label: t("work"),
                value: t("workDetail", { calls: run.toolCalls, ms: run.durationMs ?? 0 }),
              },
            ]}
          />
        </Card>
        {run.status === "SUCCEEDED" ? (
          <Card title={t("explanationTitle")}>
            {run.partial ? (
              <p className="text-muted mb-2 text-sm" data-testid="run-partial">
                {t("runPartial")}
              </p>
            ) : null}
            {explanation ? (
              <div className="space-y-2" data-testid="explanation">
                <p className="text-sm leading-relaxed whitespace-pre-line">{explanation}</p>
                <p className="text-muted text-xs">
                  {t("explanationBy", { model: run.explanationModel ?? "" })}
                </p>
              </div>
            ) : (
              <p className="text-muted text-sm">
                {run.explanationError
                  ? t("explanationError", { error: run.explanationError })
                  : t("noExplanation")}
              </p>
            )}
            {canExplain ? (
              <ActionForm
                action={explainRunAction.bind(null, orgSlug, run.id)}
                submitLabel={explanation ? t("explainAgain") : t("explain")}
                pendingLabel={t("explaining")}
                submitVariant="secondary"
                className="mt-3 space-y-2"
              >
                <p className="text-muted text-xs">{t("explainHint")}</p>
              </ActionForm>
            ) : null}
          </Card>
        ) : null}
        {figures.length > 0 ? (
          <Card title={t("figures")}>
            <Table label={t("figures")}>
              <thead>
                <tr>
                  <Th>{t("branch")}</Th>
                  <Th>{t("orders")}</Th>
                  <Th>{t("sales")}</Th>
                  <Th>{t("voids")}</Th>
                  <Th>{t("refunds")}</Th>
                </tr>
              </thead>
              <tbody>
                {figures.map((f) => (
                  <tr key={f.branchId}>
                    <Td>
                      <span className="ltr-value font-mono text-xs">{f.code}</span> — {f.name}
                    </Td>
                    <Td className="tabular-nums">{f.orders}</Td>
                    <Td className="ltr-value tabular-nums">{f.sales}</Td>
                    <Td className="tabular-nums">{f.voids}</Td>
                    <Td className="tabular-nums">{f.refunds}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ) : null}
        <Card title={t("findingsLabel")}>
          {run.findings.length === 0 ? (
            <p className="text-muted text-sm">{t("noFindings")}</p>
          ) : (
            <ul className="space-y-2 text-sm" data-testid="findings">
              {run.findings.map((f) => {
                const i = f.index;
                const inv = investigations.get(i);
                return (
                  <li key={i} className="space-y-2">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <Badge tone={tone[f.severity]}>{t(`severity.${f.severity}`)}</Badge>
                      {isNew.has(i) ? (
                        <span data-testid="finding-new">
                          <Badge tone="muted">{t("newFinding")}</Badge>
                        </span>
                      ) : null}
                      <span>{t(`findings.${f.code as "NO_SALES"}`, f.params)}</span>
                      {f.link ? (
                        <Link
                          href={`${base}/${f.link}`}
                          className="text-primary text-xs hover:underline"
                        >
                          {t("open")}
                        </Link>
                      ) : null}
                      {canInvestigate ? (
                        <ActionForm
                          action={investigateAction.bind(null, orgSlug, run.id, i)}
                          submitLabel={inv ? t("investigateAgain") : t("investigate")}
                          pendingLabel={t("investigating")}
                          submitVariant="secondary"
                          className="inline-flex flex-col gap-1"
                        >
                          <span />
                        </ActionForm>
                      ) : null}
                    </div>
                    {inv?.result ? (
                      <div
                        className="border-border bg-surface-muted space-y-2 rounded-md border p-3"
                        data-testid="investigation"
                      >
                        <p className="whitespace-pre-line">{inv.result.summary[lang]}</p>
                        {inv.result.causes.length ? (
                          <div>
                            <p className="font-medium">{t("causes")}</p>
                            <ul className="list-disc ps-5">
                              {inv.result.causes.map((c, k) => (
                                <li key={k}>{c[lang]}</li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        <div>
                          <p className="font-medium">
                            {t(`nextStepKinds.${inv.result.nextStep.kind}`)}:{" "}
                            {inv.result.nextStep.title[lang]}
                          </p>
                          <p className="whitespace-pre-line">{inv.result.nextStep.body[lang]}</p>
                        </div>
                        {canInvestigate ? (
                          <ActionForm
                            action={followUpAction.bind(null, orgSlug, inv.id)}
                            submitLabel={t("addFollowUp")}
                            pendingLabel={t("saving")}
                            submitVariant="secondary"
                            className="inline-flex flex-col gap-1"
                          >
                            <span />
                          </ActionForm>
                        ) : null}
                        <p className="text-muted text-xs">
                          {inv.automatic ? <Badge tone="neutral">{t("automatic")}</Badge> : null}{" "}
                          {t("investigatedBy", {
                            model: inv.model ?? "",
                            tools: inv.toolCalls.map((c) => c.name).join(", ") || "—",
                          })}
                        </p>
                      </div>
                    ) : inv ? (
                      <p className="text-danger text-xs">
                        {t("investigationFailed", { error: inv.error ?? "" })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        {run.status === "SUCCEEDED" ? (
          <Card title={t("sincePrevious")}>
            {compared.previous ? (
              <div className="space-y-2 text-sm" data-testid="since-previous">
                <p>
                  {t("sincePreviousSummary", {
                    added: compared.added.length,
                    still: compared.still.length,
                    resolved: compared.resolved.length,
                  })}{" "}
                  <Link
                    href={`${base}/agents/runs/${compared.previous.id}`}
                    className="text-primary hover:underline"
                  >
                    {t("previousRun")}:{" "}
                    {format.dateTime(compared.previous.startedAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </Link>
                </p>
                {compared.resolved.length ? (
                  <div>
                    <p className="font-medium">{t("resolvedFindings")}</p>
                    <ul className="text-muted list-disc ps-5" data-testid="resolved-findings">
                      {compared.resolved.map((f) => (
                        <li key={f.index}>{t(`findings.${f.code as "NO_SALES"}`, f.params)}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-muted text-sm">{t("noPreviousRun")}</p>
            )}
          </Card>
        ) : null}
        {run.proposals.length > 0 ? (
          <Card title={t("proposalsLabel")}>
            <ul className="divide-border divide-y text-sm">
              {run.proposals.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{p.title}</span>
                  <span>
                    {t(`proposalKinds.${p.kind as "REORDER"}`)} · {t(`proposalStatus.${p.status}`)}
                  </span>
                </li>
              ))}
            </ul>
            <Link
              href={`${base}/agents/inbox`}
              className="text-primary mt-3 inline-block text-sm hover:underline"
            >
              {t("toInbox")}
            </Link>
          </Card>
        ) : null}
      </div>
    </>
  );
}
