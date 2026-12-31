import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { buttonClass, inputClass } from "@/components/ui/styles";
import { ReportPdfLink } from "@/components/ui/report-pdf-link";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { CATEGORIES } from "@/modules/value/rules";
import { canSeeValue, valueReport } from "@/modules/value/service";
import { moneyFormatters } from "@/server/inventory-view";
import {
  createInitiativeAction,
  endInitiativeAction,
  startInitiativeAction,
  validateInitiativeAction,
} from "./actions";

/** Value Realization Center (ADR-322): estimated, validated and actual value, and what it cost. */
export default async function ValuePage({ params, searchParams }: PageProps<"/o/[orgSlug]/value">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeValue(ctx)) notFound();
  const sp = await searchParams;
  const raw = (Array.isArray(sp.period) ? sp.period[0] : sp.period) ?? undefined;
  const [t, tc, moneyOf, r] = await Promise.all([
    getTranslations("value"),
    getTranslations("common"),
    moneyFormatters(),
    valueReport(ctx, raw),
  ]);
  const amounts = (list: Array<{ currency: string; amount: { toString(): string } }>) =>
    list.length ? list.map((a) => moneyOf(a.currency).money(a.amount)).join(" · ") : "—";
  const base = `/o/${orgSlug}/value`;
  const label =
    r.period.kind === "YEAR"
      ? t("yearLabel", { year: r.period.key })
      : t("monthLabel", { month: r.period.key });
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <form method="get" className="flex items-end gap-2">
            <label className="text-sm font-medium">
              {t("period")}
              <input
                name="period"
                defaultValue={r.period.key}
                placeholder="2026-12 / 2026"
                className={`${inputClass} mt-1 w-40`}
                dir="ltr"
              />
            </label>
            <button type="submit" className={buttonClass("secondary")}>
              {t("show")}
            </button>
          </form>
          <ReportPdfLink href={`${base}/pdf?period=${r.period.key}`} />
        </div>
        <Alert tone="info">{t("tiersNote")}</Alert>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card title={t("estimatedTitle")}>
            <div className="space-y-2 text-sm" data-testid="value-estimated">
              <p className="text-muted text-xs">{t("estimatedHint")}</p>
              <p>
                <span className="text-muted">{t("fromInitiatives")}:</span>{" "}
                <span className="ltr-value font-semibold">{amounts(r.estimated.initiatives)}</span>
              </p>
              <p>
                <span className="text-muted">{t("fromAgents")}:</span>{" "}
                <span className="ltr-value font-semibold">{amounts(r.estimated.agents)}</span>
                <span className="text-muted block text-xs">
                  {t("agentsNote", { count: r.estimated.agentProposals })}
                </span>
              </p>
              {Number(r.estimated.hours) > 0 ? (
                <p>{t("hours", { hours: r.estimated.hours.toString() })}</p>
              ) : null}
            </div>
          </Card>
          <Card title={t("validatedTitle")}>
            <div className="space-y-2 text-sm" data-testid="value-validated">
              <p className="text-muted text-xs">{t("validatedHint")}</p>
              <p className="ltr-value text-lg font-semibold">{amounts(r.validated.initiatives)}</p>
              {Number(r.validated.hours) > 0 ? (
                <p>{t("hours", { hours: r.validated.hours.toString() })}</p>
              ) : null}
            </div>
          </Card>
          <Card title={t("feesTitle")}>
            <div className="space-y-2 text-sm" data-testid="value-fees">
              <p className="text-muted text-xs">{t("feesHint")}</p>
              <p className="ltr-value text-lg font-semibold">
                {r.fees.length ? amounts(r.fees) : t("noFees")}
              </p>
              {r.roi.validated.map((x) => (
                <p key={x.currency} data-testid="value-roi">
                  {t("roiValidated", { multiple: x.multiple.toString(), currency: x.currency })}
                </p>
              ))}
              {r.roi.estimated.map((x) => (
                <p key={x.currency} className="text-muted text-xs">
                  {t("roiEstimated", { multiple: x.multiple.toString(), currency: x.currency })}
                </p>
              ))}
            </div>
          </Card>
        </div>

        <Card title={t("actualTitle", { period: label })}>
          <p className="text-muted mb-3 text-xs">
            {t("actualHint", { previous: r.period.previous.key })}
          </p>
          {!r.actual ? (
            <p className="text-muted text-sm">{t("noPnlAccess")}</p>
          ) : !r.actual.hasSales ? (
            <p className="text-muted text-sm" data-testid="value-no-sales">
              {t("noSales")}
            </p>
          ) : (
            <Table label={t("actualTitle", { period: label })}>
              <thead>
                <tr>
                  <Th>{t("measure")}</Th>
                  <Th>{t("thisPeriod")}</Th>
                  <Th>{t("previousPeriod")}</Th>
                  <Th>{t("change")}</Th>
                </tr>
              </thead>
              <tbody data-testid="value-actual">
                {r.actual.rows.map((row) => (
                  <tr key={row.key}>
                    <Td>{t(`actual.${row.key as "sales"}`)}</Td>
                    <Td className="ltr-value tabular-nums">
                      {row.now === null
                        ? "—"
                        : row.money
                          ? moneyOf(r.actual!.currency).money(row.now)
                          : `${row.now.toString()}%`}
                    </Td>
                    <Td className="ltr-value tabular-nums">
                      {row.before === null
                        ? "—"
                        : row.money
                          ? moneyOf(r.actual!.currency).money(row.before)
                          : `${row.before.toString()}%`}
                    </Td>
                    <Td className="tabular-nums">
                      {row.change === null
                        ? "—"
                        : `${row.change.isNegative() ? "" : "+"}${row.change.toString()}%`}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <ul className="mt-3 space-y-1 text-sm" data-testid="value-compliance">
            <li>
              {t("actionsDone", {
                now: r.compliance.actionsDone,
                before: r.compliance.actionsDonePrev,
              })}
            </li>
            <li>
              {t("ncsClosed", { now: r.compliance.ncsClosed, before: r.compliance.ncsClosedPrev })}
            </li>
            <li>
              {r.compliance.healthNow === null
                ? t("noHealth")
                : t("health", {
                    now: r.compliance.healthNow.toFixed(1),
                    before:
                      r.compliance.healthBefore === null
                        ? "—"
                        : r.compliance.healthBefore.toFixed(1),
                  })}
            </li>
          </ul>
          {r.actual?.otherCurrencies ? (
            <p className="text-muted mt-2 text-xs">
              {t("otherCurrencies", { currency: r.actual.currency })}
            </p>
          ) : null}
        </Card>

        <Card title={t("initiativesTitle")}>
          <p className="text-muted mb-3 text-xs">{t("initiativesHint")}</p>
          {r.initiatives.length === 0 ? (
            <p className="text-muted text-sm">{t("noInitiatives")}</p>
          ) : (
            <ul className="space-y-3" data-testid="value-initiatives">
              {r.initiatives.map((i) => (
                <li key={i.id} className="border-border rounded-lg border p-3 text-sm">
                  <p className="font-medium">
                    {i.title}
                    <span className="ms-2">
                      <Badge tone={i.validated ? "success" : "muted"}>
                        {i.validated ? t("validatedBadge") : t("estimatedBadge")}
                      </Badge>
                    </span>
                    <span className="ms-2">
                      <Badge tone="neutral">{t(`statuses.${i.status as "ACTIVE"}`)}</Badge>
                    </span>
                  </p>
                  <p className="text-muted text-xs">
                    {t(`categories.${i.category as "OTHER"}`)}
                    {i.estimatedMonthly
                      ? ` · ${t("estimatedLine", { amount: moneyOf(i.currency).money(i.estimatedMonthly) })}`
                      : ""}
                    {i.estimatedHours ? ` · ${t("hoursLine", { hours: i.estimatedHours })}` : ""}
                    {i.startedOn ? ` · ${t("since", { date: i.startedOn })}` : ""}
                    {i.endedOn ? ` · ${t("until", { date: i.endedOn })}` : ""}
                    {` · ${t("monthsInPeriod", { count: i.monthsInPeriod })}`}
                  </p>
                  {i.validated ? (
                    <p className="text-success text-xs">
                      {t("validatedLine", {
                        amount: i.validatedMonthly
                          ? moneyOf(i.currency).money(i.validatedMonthly)
                          : "—",
                        name: i.validatedBy ?? "—",
                        evidence: i.evidence ?? "",
                      })}
                    </p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-4">
                    {i.status === "PLANNED" ? (
                      <ActionForm
                        action={startInitiativeAction.bind(null, orgSlug, i.id)}
                        submitLabel={t("start")}
                        submitVariant="secondary"
                        className="flex items-end gap-2"
                      >
                        <TextField
                          name="startedOn"
                          type="date"
                          label={t("startedOn")}
                          defaultValue={r.today}
                        />
                      </ActionForm>
                    ) : null}
                    {i.status === "ACTIVE" ? (
                      <ActionForm
                        action={endInitiativeAction.bind(null, orgSlug, i.id)}
                        submitLabel={t("end")}
                        submitVariant="secondary"
                        className="flex items-end gap-2"
                      >
                        <TextField
                          name="endedOn"
                          type="date"
                          label={t("endedOn")}
                          defaultValue={r.today}
                        />
                      </ActionForm>
                    ) : null}
                    {i.canValidate ? (
                      <ActionForm
                        action={validateInitiativeAction.bind(null, orgSlug, i.id)}
                        submitLabel={t("validate")}
                        submitVariant="secondary"
                        className="grid gap-2 sm:grid-cols-4"
                      >
                        <TextField
                          name="validatedMonthly"
                          label={t("validatedMonthly", { currency: i.currency })}
                          inputMode="decimal"
                          dir="ltr"
                          optionalLabel={tc("optional")}
                        />
                        <TextField
                          name="validatedHours"
                          label={t("validatedHours")}
                          inputMode="decimal"
                          dir="ltr"
                          optionalLabel={tc("optional")}
                        />
                        <div className="sm:col-span-2">
                          <TextField
                            name="evidence"
                            label={t("evidence")}
                            hint={t("evidenceHint")}
                          />
                        </div>
                      </ActionForm>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4">
            <ActionForm
              action={createInitiativeAction.bind(null, orgSlug)}
              submitLabel={t("addInitiative")}
              className="grid gap-3 sm:grid-cols-4"
            >
              <div className="sm:col-span-2">
                <TextField name="title" label={t("initiative")} />
              </div>
              <SelectField
                name="category"
                label={t("category")}
                options={CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))}
              />
              <TextField
                name="currency"
                label={t("currency")}
                defaultValue={ctx.baseCurrency}
                dir="ltr"
              />
              <TextField
                name="estimatedMonthly"
                label={t("estimatedMonthly")}
                inputMode="decimal"
                dir="ltr"
                optionalLabel={tc("optional")}
              />
              <TextField
                name="estimatedHours"
                label={t("estimatedHours")}
                inputMode="decimal"
                dir="ltr"
                optionalLabel={tc("optional")}
              />
              <SelectField
                name="status"
                label={t("statusLabel")}
                options={[
                  { value: "PLANNED", label: t("statuses.PLANNED") },
                  { value: "ACTIVE", label: t("statuses.ACTIVE") },
                ]}
                defaultValue="PLANNED"
              />
              <TextField
                name="startedOn"
                type="date"
                label={t("startedOn")}
                optionalLabel={tc("optional")}
              />
            </ActionForm>
          </div>
        </Card>
      </div>
    </>
  );
}
