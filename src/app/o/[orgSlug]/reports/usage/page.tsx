import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { CompanySelect } from "@/components/reports/company-select";
import { PeriodForm } from "@/components/reports/period-form";
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { buttonClass } from "@/components/ui/styles";
import type { Decimal } from "@/lib/decimal";
import { isUuid } from "@/lib/uuid";
import { canSeeUsage, usageReport } from "@/modules/analytics/usage";
import { VARIANCE_FLAG_PERCENT } from "@/modules/analytics/usage-rules";
import { listCompanies } from "@/modules/organizations/companies";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { moneyFormatter, productName, quantityFormatter } from "@/server/inventory-view";
import { reportPeriod } from "@/server/report-period";

/** Theoretical against actual usage per warehouse and product (ADR-269). */
export default async function UsageReportPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/reports/usage">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeUsage(ctx)) notFound();
  const period = reportPeriod(sp, ctx.timeZone);
  const company = typeof sp.company === "string" && isUuid(sp.company) ? sp.company : "";
  const [t, locale, r, companies, qty] = await Promise.all([
    getTranslations(),
    getLocale(),
    usageReport(ctx, period, { companyId: company || undefined }),
    listCompanies(ctx),
    quantityFormatter(),
  ]);
  const money = await moneyFormatter(r.currency);
  const m = (v: Decimal) => <span className="ltr-value whitespace-nowrap">{money.money(v)}</span>;
  const q = (v: Decimal) =>
    v.isZero() ? (
      <span className="text-muted">—</span>
    ) : (
      <span className="ltr-value tabular-nums">{qty(v)}</span>
    );
  const pct = (v: Decimal | null) =>
    v === null ? (
      <span className="text-muted">—</span>
    ) : (
      <span className="ltr-value tabular-nums">{v.toFixed(1)}%</span>
    );
  const query = `from=${period.from}&to=${period.to}${company ? `&company=${company}` : ""}`;
  const tone = { HIGH_VARIANCE: "danger", NOT_COUNTED: "warning", GAIN: "neutral" } as const;
  return (
    <>
      <PageHeader
        title={t("usageReport.title")}
        description={t("usageReport.hint")}
        actions={
          <span className="flex flex-wrap gap-2">
            <a
              href={`/o/${orgSlug}/reports/usage/export?${query}`}
              className={buttonClass("secondary")}
            >
              {t("reports.downloadCsv")}
            </a>
            <a
              href={`/o/${orgSlug}/reports/usage/export?${query}&format=xlsx`}
              className={buttonClass("secondary")}
            >
              {t("common.excel")}
            </a>
          </span>
        }
      />
      <div className="space-y-6">
        <PeriodForm from={period.from} to={period.to}>
          <CompanySelect companies={companies} value={company} />
        </PeriodForm>
        {r.missingRates.length > 0 ? (
          <Alert tone="error">
            {t("fx.missingRates", { currencies: r.missingRates.join(", ") })}
          </Alert>
        ) : null}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="usage-totals">
          {[
            { label: t("usageReport.theoretical"), value: m(r.total.theoretical) },
            { label: t("usageReport.waste"), value: m(r.total.waste) },
            { label: t("usageReport.unexplained"), value: m(r.total.unexplained) },
            { label: t("usageReport.actual"), value: m(r.total.actual) },
            { label: t("usageReport.variancePercent"), value: pct(r.total.variancePercent) },
          ].map((k) => (
            <div key={k.label} className="border-border bg-surface rounded-xl border p-4 shadow-sm">
              <p className="text-muted text-xs font-medium">{k.label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">{k.value}</p>
            </div>
          ))}
        </div>
        <p className="text-muted text-xs">
          {t("usageReport.basis", { currency: r.currency, percent: VARIANCE_FLAG_PERCENT })}
        </p>
        {r.notCounted > 0 ? (
          <Alert tone="info">{t("usageReport.notCountedHint", { count: r.notCounted })}</Alert>
        ) : null}
        <Card title={t("usageReport.byProduct")}>
          {r.lines.length === 0 ? (
            <EmptyState title={t("usageReport.none")} />
          ) : (
            <Table label={t("usageReport.byProduct")}>
              <thead>
                <tr>
                  <Th>{t("usageReport.warehouse")}</Th>
                  <Th>{t("usageReport.product")}</Th>
                  <Th>{t("usageReport.theoretical")}</Th>
                  <Th>{t("usageReport.waste")}</Th>
                  <Th>{t("usageReport.unexplained")}</Th>
                  <Th>{t("usageReport.actual")}</Th>
                  <Th>{t("usageReport.variancePercent")}</Th>
                  <Th>{t("usageReport.varianceValue")}</Th>
                  <Th>{t("usageReport.lastCounted")}</Th>
                </tr>
              </thead>
              <tbody>
                {r.lines.map((l) => (
                  <tr
                    key={`${l.warehouse.id}|${l.product.id}`}
                    data-testid="usage-line"
                    data-sku={l.product.sku}
                  >
                    <Td className="ltr-value font-mono text-xs">{l.warehouse.code}</Td>
                    <Td>
                      <span className="ltr-value font-mono text-xs">{l.product.sku}</span>{" "}
                      {productName(l.product, locale)}
                      <span className="text-muted block text-xs">
                        {t("usageReport.unit", { unit: l.product.baseUom.code })}
                      </span>
                      {l.flags.length ? (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {l.flags.map((f) => (
                            <Badge key={f} tone={tone[f]}>
                              {t(`usageReport.flags.${f}`)}
                            </Badge>
                          ))}
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      {q(l.quantities.theoretical)}
                      {l.quantities.shortfall.gt(0) ? (
                        <span className="text-muted block text-xs">
                          {t("usageReport.shortfall", { quantity: qty(l.quantities.shortfall) })}
                        </span>
                      ) : null}
                    </Td>
                    <Td>{q(l.quantities.waste)}</Td>
                    <Td>{q(l.quantities.unexplained)}</Td>
                    <Td>{q(l.quantities.actual)}</Td>
                    <Td>{pct(l.quantities.variancePercent)}</Td>
                    <Td>{m(l.value.variance)}</Td>
                    <Td className="ltr-value whitespace-nowrap">
                      {l.lastCountedAt ? (
                        l.lastCountedAt.toISOString().slice(0, 10)
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
