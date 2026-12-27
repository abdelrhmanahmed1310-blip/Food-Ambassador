import Link from "next/link";
import { ReportPdfLink } from "@/components/ui/report-pdf-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AttentionList } from "@/components/reports/attention-list";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { canSeeControlTower, controlTower } from "@/modules/controltower/service";
import type { Band, Tile } from "@/modules/controltower/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { moneyFormatters } from "@/server/inventory-view";

const BORDER: Record<Band, string> = {
  POOR: "border-danger",
  FAIR: "border-warning",
  GOOD: "border-border",
  NONE: "border-border",
};
const TONE = { POOR: "danger", FAIR: "warning", GOOD: "success" } as const;

/** The AI Control Tower (ADR-300): figures across modules, each saying where it comes from. */
export default async function ControlTowerPage({
  params,
}: PageProps<"/o/[orgSlug]/control-tower">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeControlTower(ctx)) notFound();
  const [t, ta, format, moneyOf, tower] = await Promise.all([
    getTranslations("controlTower"),
    getTranslations("agents"),
    getFormatter(),
    moneyFormatters(),
    controlTower(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const shown = (k: Tile) => {
    if (k.value === null) return t("noData");
    if (k.unit === "PERCENT")
      return format.number(Number(k.value) / 100, { style: "percent", maximumFractionDigits: 1 });
    if (k.unit === "MONEY") return moneyOf(k.currency ?? ctx.groupCurrency).money(k.value);
    return format.number(Number(k.value));
  };
  const value = tower.agentValue;
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("intro")}
        actions={<ReportPdfLink href={`/o/${orgSlug}/control-tower/pdf`} />}
      />
      <div className="space-y-6">
        <p className="text-muted text-sm" data-testid="tower-legend">
          {t("legend")}
        </p>
        {tower.tiles.length === 0 ? (
          <p className="text-muted text-sm">{t("empty")}</p>
        ) : (
          <div
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="tower-tiles"
          >
            {tower.tiles.map((k) => (
              <Link
                key={k.key}
                href={`${base}/${k.link}`}
                data-tile={k.key}
                data-band={k.band}
                className={`bg-surface block rounded-xl border p-4 shadow-sm hover:shadow ${BORDER[k.band]}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-muted text-xs font-medium">{t(`tiles.${k.key}.label`)}</p>
                  <Badge tone="muted">{t(`provenance.${k.provenance}`)}</Badge>
                </div>
                <p className="ltr-value mt-2 text-2xl font-bold tabular-nums">{shown(k)}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  {k.band !== "NONE" ? (
                    <Badge tone={TONE[k.band]}>{t(`bands.${k.band}`)}</Badge>
                  ) : null}
                  <span className="text-muted">
                    {t(`tiles.${k.key}.hint`, { days: k.days ?? 0 })}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
        {value ? (
          <Card title={t("valueTitle")}>
            {value.total.length === 0 ? (
              <p className="text-muted text-sm">{t("valueNone")}</p>
            ) : (
              <ul className="space-y-1 text-sm" data-testid="tower-value">
                {value.total.map((l) => (
                  <li key={l.metric}>
                    {ta(`valueMetrics.${l.metric}`, { count: l.count })}
                    {l.amounts.length
                      ? ` — ${l.amounts.map((a) => moneyOf(a.currency).money(a.amount)).join(" + ")}`
                      : ""}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-muted mt-2 text-xs">{t("valueHint")}</p>
          </Card>
        ) : null}
        <Card title={t("attentionTitle")}>
          <AttentionList items={tower.attention} base={base} currency={ctx.baseCurrency} />
        </Card>
      </div>
    </>
  );
}
