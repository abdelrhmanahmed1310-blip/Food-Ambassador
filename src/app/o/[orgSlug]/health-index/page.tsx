import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, CheckboxGroup, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { DIMENSIONS, THRESHOLDS, type Level } from "@/modules/health-index/rules";
import { canSeeHealthIndex, healthIndex } from "@/modules/health-index/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { moneyFormatters } from "@/server/inventory-view";
import { recordHealthSnapshotAction, saveHealthSettingsAction } from "./actions";

const LEVEL_TONE: Record<Level, "danger" | "warning" | "neutral" | "success"> = {
  CRITICAL: "danger",
  DEVELOPING: "warning",
  ESTABLISHED: "neutral",
  ADVANCED: "success",
  EXCELLENCE: "success",
};

/** Food Business Health Index (ADR-315): eight dimensions scored from the records. */
export default async function HealthIndexPage({ params }: PageProps<"/o/[orgSlug]/health-index">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeHealthIndex(ctx)) notFound();
  const [t, ta, format, moneyOf, hi] = await Promise.all([
    getTranslations("healthIndex"),
    getTranslations("agents"),
    getFormatter(),
    moneyFormatters(),
    healthIndex(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const one = (n: number) =>
    format.number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const money = moneyOf(hi.impacts.currency);
  const dim = (d: string) => t(`dimensions.${d as "FOOD_SAFETY"}`);
  const measure = (m: string) => t(`measures.${m as "FS_COMPLIANCE"}`);
  const level = (l: Level | null) =>
    l ? (
      <Badge tone={LEVEL_TONE[l]}>{t(`levels.${l}`)}</Badge>
    ) : (
      <Badge tone="neutral">{t("notAssessed")}</Badge>
    );
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        {hi.alerts.length ? (
          <div data-testid="health-alerts">
            <Alert tone="error">
              <p className="font-semibold">{t("alertsTitle")}</p>
              <ul className="mt-1 list-disc ps-5">
                {hi.alerts.map((a) => (
                  <li key={a.key}>
                    <Link href={`${base}/${a.link}`} className="underline">
                      {t(`alerts.${a.key}`, { count: a.count })}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs">{t("alertsNote")}</p>
            </Alert>
          </div>
        ) : null}

        <Card title={t("overallTitle")}>
          <div className="flex flex-wrap items-end gap-6" data-testid="health-overall">
            <div>
              <p className="text-4xl font-semibold tabular-nums">
                {hi.overall === null ? "—" : one(hi.overall)}
                {hi.overall === null ? null : <span className="text-muted text-lg"> / 100</span>}
              </p>
              <div className="mt-1">{level(hi.level)}</div>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <dt className="text-muted">{t("evidence")}</dt>
              <dd className="tabular-nums" data-testid="health-evidence">
                {hi.evidence}%
              </dd>
              <dt className="text-muted">{t("confidence")}</dt>
              <dd>{t(`confidenceLevels.${hi.confidence}`)}</dd>
              <dt className="text-muted">{t("asOf")}</dt>
              <dd>
                {format.dateTime(hi.calculatedAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: ctx.timeZone,
                })}
              </dd>
            </dl>
          </div>
          {hi.overall === null ? (
            <p className="text-muted mt-3 text-sm" data-testid="health-withheld">
              {t("withheld")}
            </p>
          ) : null}
          <p className="text-muted mt-3 text-xs" data-testid="health-self-share">
            {t("selfShare", { share: hi.selfShare })}
          </p>
          <p className="text-muted mt-1 text-xs">{t("benchmarkNone")}</p>
          <div className="mt-3">
            <Link
              href={`${base}/health-index/assessment`}
              className="text-primary text-sm hover:underline"
            >
              {t("assessmentLink")}
            </Link>
          </div>
        </Card>

        <Card title={t("dimensionsTitle")}>
          <Table label={t("dimensionsTitle")}>
            <thead>
              <tr>
                <Th>{t("dimension")}</Th>
                <Th>{t("weight")}</Th>
                <Th>{t("score")}</Th>
                <Th>{t("measured")}</Th>
                <Th>{t("selfAssessed")}</Th>
                <Th>{t("level")}</Th>
                <Th>{t("evidence")}</Th>
              </tr>
            </thead>
            <tbody data-testid="health-dimensions">
              {hi.dimensions.map((d) => (
                <tr key={d.dimension}>
                  <Td>{dim(d.dimension)}</Td>
                  <Td className="tabular-nums">
                    {d.applicable ? `${d.weight}%` : t("notApplicable")}
                  </Td>
                  <Td className="tabular-nums">{d.score === null ? "—" : `${d.score}%`}</Td>
                  <Td className="tabular-nums">{d.measured === null ? "—" : `${d.measured}%`}</Td>
                  <Td className="tabular-nums">
                    {d.selfAssessed === null ? "—" : `${d.selfAssessed}%`}
                    {d.claimGap ? (
                      <span className="ms-2" data-testid={`claim-gap-${d.dimension}`}>
                        <Badge tone="warning">{t("claimGap")}</Badge>
                      </span>
                    ) : null}
                  </Td>
                  <Td>{d.applicable ? level(d.level) : "—"}</Td>
                  <Td className="tabular-nums">{d.evidence}%</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card title={t("recommendationsTitle")}>
          <p className="text-muted mb-3 text-xs">{t("recommendationsHint")}</p>
          {hi.recommendations.length === 0 ? (
            <p className="text-muted text-sm">{t("noRecommendations")}</p>
          ) : (
            <ol
              className="list-decimal space-y-2 ps-5 text-sm"
              data-testid="health-recommendations"
            >
              {hi.recommendations.map((r) => (
                <li key={r.measure ?? r.question ?? `assess-${r.dimension}`}>
                  <Link href={`${base}/${r.link}`} className="text-primary hover:underline">
                    {r.kind === "IMPROVE"
                      ? t("improve", { measure: measure(r.measure!), score: r.score ?? 0 })
                      : r.kind === "EVIDENCE"
                        ? t("addEvidence", { measure: measure(r.measure!) })
                        : r.kind === "PRACTICE"
                          ? t("putInPlace", {
                              practice: t(`questions.${r.question as "FS_HACCP_PLAN"}`),
                            })
                          : t("assessDimension", { dimension: dim(r.dimension) })}
                  </Link>
                  {r.kind === "PRACTICE" ? (
                    <span className="text-muted"> · {t("provenance.SELF_ASSESSED")}</span>
                  ) : null}
                  <span className="text-muted"> · {dim(r.dimension)}</span>
                  {r.agent ? (
                    <span className="text-muted">
                      {" · "}
                      {t("agent", { agent: ta(`kinds.${r.agent as "REPLENISHMENT"}.name`) })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
          <p className="text-muted mt-3 text-xs" data-testid="health-impact">
            {t("impact", {
              waste: money.money(hi.impacts.waste),
              expiring: money.money(hi.impacts.expiringStock),
            })}
          </p>
        </Card>

        <Card title={t("measuresTitle")}>
          <Table label={t("measuresTitle")}>
            <thead>
              <tr>
                <Th>{t("measure")}</Th>
                <Th>{t("dimension")}</Th>
                <Th>{t("figure")}</Th>
                <Th>{t("score")}</Th>
                <Th>{t("source")}</Th>
              </tr>
            </thead>
            <tbody data-testid="health-measures">
              {hi.dimensions.flatMap((d) =>
                d.measures.map((m) => (
                  <tr key={m.key}>
                    <Td>
                      <Link href={`${base}/${m.link}`} className="text-primary hover:underline">
                        {measure(m.key)}
                      </Link>
                      {m.days ? (
                        <span className="text-muted text-xs"> · {t("days", { days: m.days })}</span>
                      ) : null}
                    </Td>
                    <Td>{dim(d.dimension)}</Td>
                    <Td className="tabular-nums">
                      {m.figure ?? (
                        <span className="text-muted">
                          {t(`missing.${(m.missing ?? "noRecords") as "noRecords"}`)}
                        </span>
                      )}
                    </Td>
                    <Td className="tabular-nums">{m.score ?? "—"}</Td>
                    <Td className="text-xs">{t(`provenance.${m.provenance}`)}</Td>
                  </tr>
                )),
              )}
            </tbody>
          </Table>
        </Card>

        <Card title={t("trendTitle")}>
          {hi.history.length === 0 ? (
            <p className="text-muted text-sm">{t("noTrend")}</p>
          ) : (
            <Table label={t("trendTitle")}>
              <thead>
                <tr>
                  <Th>{t("day")}</Th>
                  <Th>{t("score")}</Th>
                  <Th>{t("evidence")}</Th>
                  <Th>{t("criticalAlerts")}</Th>
                </tr>
              </thead>
              <tbody data-testid="health-trend">
                {hi.history.map((h) => (
                  <tr key={h.day.toISOString()}>
                    <Td>{format.dateTime(h.day, { dateStyle: "medium", timeZone: "UTC" })}</Td>
                    <Td className="tabular-nums">{h.overall === null ? "—" : one(h.overall)}</Td>
                    <Td className="tabular-nums">{h.evidence}%</Td>
                    <Td className="tabular-nums">{h.alerts}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <div className="mt-3">
            <ActionForm
              action={recordHealthSnapshotAction.bind(null, orgSlug)}
              submitLabel={t("saveToday")}
              submitVariant="secondary"
              className=""
            >
              <p className="text-muted text-xs">{t("trendHint")}</p>
            </ActionForm>
          </div>
        </Card>

        <Card title={t("methodTitle")}>
          <div className="space-y-2 text-sm" data-testid="health-method">
            <p>{t("method1")}</p>
            <p>{t("method2")}</p>
            <p>{t("method3")}</p>
            <p>{t("method5")}</p>
            <p>
              {t("thresholds", {
                waste: `${THRESHOLDS.WASTE_SHARE.good}–${THRESHOLDS.WASTE_SHARE.poor}`,
                usage: `${THRESHOLDS.USAGE_VARIANCE.good}–${THRESHOLDS.USAGE_VARIANCE.poor}`,
                cost: `${THRESHOLDS.FOOD_COST_OVER_TARGET.good}–${THRESHOLDS.FOOD_COST_OVER_TARGET.poor}`,
                margin: `${THRESHOLDS.MARGIN_DROP.good}–${THRESHOLDS.MARGIN_DROP.poor}`,
              })}
            </p>
            <p className="text-muted">{t("method4")}</p>
          </div>
        </Card>

        <Card title={t("settingsTitle")}>
          <ActionForm
            action={saveHealthSettingsAction.bind(null, orgSlug)}
            submitLabel={t("saveSettings")}
          >
            <p className="text-muted text-xs">{t("settingsHint")}</p>
            <div className="grid gap-4 sm:grid-cols-4">
              {DIMENSIONS.map((d) => (
                <TextField
                  key={d}
                  name={d}
                  label={`${dim(d)} (%)`}
                  defaultValue={String(hi.settings.weights[d])}
                  inputMode="numeric"
                  dir="ltr"
                />
              ))}
            </div>
            <CheckboxGroup
              name="notApplicable"
              legend={t("notApplicableLegend")}
              options={DIMENSIONS.map((d) => ({ value: d, label: dim(d) }))}
              defaultValues={hi.settings.notApplicable}
            />
            <TextField
              name="foodCostTarget"
              label={t("foodCostTarget")}
              defaultValue={hi.settings.foodCostTarget?.toString() ?? ""}
              inputMode="decimal"
              dir="ltr"
            />
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
