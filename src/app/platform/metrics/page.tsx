import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Card, Table, Td, Th } from "@/components/ui/primitives";
import { platformOperator } from "@/modules/billing/platform";
import { platformMetrics } from "@/modules/platform/metrics";
import { ACTIVATION_DAYS } from "@/modules/platform/metrics-rules";

/** Platform success metrics for the operator (ADR-329). */
export default async function PlatformMetricsPage() {
  const who = await platformOperator();
  if (!who) redirect("/sign-in?next=/platform/metrics");
  if (!who.ok) {
    if (who.reason === "NOT_LISTED") notFound();
    redirect("/platform");
  }
  const [t, format, m] = await Promise.all([
    getTranslations("platformMetrics"),
    getFormatter(),
    platformMetrics(who.operator),
  ]);
  const n = (v: number) => format.number(v);
  const money = (v: { toString(): string }, currency: string) =>
    format.number(Number(v.toString()), { style: "currency", currency });
  const f = m.activation.funnel;
  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted text-sm">{t("intro")}</p>
        <p className="flex gap-4 text-sm">
          <Link href="/platform/control" className="text-primary hover:underline">
            {t("toControl")}
          </Link>
          <Link href="/platform" className="text-primary hover:underline">
            {t("toBilling")}
          </Link>
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-3">
        <Card title={t("activationTitle")}>
          <p className="text-3xl font-semibold tabular-nums" data-testid="pm-activation">
            {m.activation.rate === null ? "—" : `${m.activation.rate}%`}
          </p>
          <p className="text-muted text-xs">
            {t("activationLine", {
              days: ACTIVATION_DAYS,
              activated: m.activation.activated,
              notActivated: m.activation.notActivated,
              pending: m.activation.pending,
            })}
          </p>
        </Card>
        <Card title={t("ttfvTitle")}>
          <p className="text-3xl font-semibold tabular-nums" data-testid="pm-ttfv">
            {m.activation.medianDays === null ? "—" : t("days", { count: m.activation.medianDays })}
          </p>
          <p className="text-muted text-xs">{t("ttfvHint")}</p>
        </Card>
        <Card title={t("mrrTitle")}>
          <div className="space-y-1" data-testid="pm-mrr">
            {m.mrr.length ? (
              m.mrr.map((x) => (
                <p key={x.currency} className="text-2xl font-semibold tabular-nums">
                  {money(x.amount, x.currency)}
                </p>
              ))
            ) : (
              <p className="text-muted text-sm">{t("noPlans")}</p>
            )}
          </div>
          <p className="text-muted text-xs">{t("mrrHint", { count: f.onPlan })}</p>
        </Card>
      </div>

      <Card title={t("funnelTitle")}>
        <ol className="grid gap-2 text-sm sm:grid-cols-5" data-testid="pm-funnel">
          {(
            [
              ["created", f.created],
              ["firstStock", f.firstStock],
              ["firstSale", f.firstSale],
              ["firstApproval", f.firstApproval],
              ["onPlan", f.onPlan],
            ] as const
          ).map(([k, v]) => (
            <li key={k} className="border-border rounded-md border p-3">
              <p className="text-2xl font-semibold tabular-nums">{n(v)}</p>
              <p className="text-muted text-xs">{t(`funnel.${k}`)}</p>
            </li>
          ))}
        </ol>
        {m.slowest.length ? (
          <>
            <h3 className="mt-4 mb-1 text-sm font-medium">{t("notActivatedTitle")}</h3>
            <ul className="text-sm">
              {m.slowest.map((o) => (
                <li key={o.name + o.createdAt.toISOString()}>
                  {o.name} ·{" "}
                  {format.dateTime(o.createdAt, { dateStyle: "medium", timeZone: "UTC" })}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Card>

      <Card title={t("monthsTitle")}>
        <Table label={t("monthsTitle")}>
          <thead>
            <tr>
              <Th>{t("month")}</Th>
              <Th>{t("signups")}</Th>
              <Th>{t("active")}</Th>
              <Th>{t("aiTokens")}</Th>
              <Th>{t("billed")}</Th>
            </tr>
          </thead>
          <tbody data-testid="pm-months">
            {m.byMonth.map((r) => (
              <tr key={r.month}>
                <Td className="ltr-value">{r.month}</Td>
                <Td className="tabular-nums">{n(r.signups)}</Td>
                <Td className="tabular-nums">{n(r.active)}</Td>
                <Td className="tabular-nums">{n(r.tokens)}</Td>
                <Td className="tabular-nums">
                  {r.billed.length
                    ? r.billed.map((b) => money(b.amount, b.currency)).join(" · ")
                    : "—"}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <p className="text-muted mt-2 text-xs">
          {t("aiPerCustomer", { tokens: m.aiPerCustomer === null ? "—" : n(m.aiPerCustomer) })}
        </p>
      </Card>

      <Card title={t("cohortsTitle")}>
        <p className="text-muted mb-2 text-xs">{t("cohortsHint")}</p>
        <Table label={t("cohortsTitle")}>
          <thead>
            <tr>
              <Th>{t("cohort")}</Th>
              <Th>{t("size")}</Th>
              {[1, 2, 3, 4, 5].map((i) => (
                <Th key={i}>{t("monthPlus", { n: i })}</Th>
              ))}
            </tr>
          </thead>
          <tbody data-testid="pm-cohorts">
            {m.cohorts.map((c) => (
              <tr key={c.month}>
                <Td className="ltr-value">{c.month}</Td>
                <Td className="tabular-nums">{n(c.size)}</Td>
                {[0, 1, 2, 3, 4].map((i) => (
                  <Td key={i} className="tabular-nums">
                    {c.retained[i] === undefined || c.retained[i] === null
                      ? "—"
                      : `${c.retained[i]}%`}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card title={t("definitionsTitle")}>
        <ul className="list-disc space-y-1 ps-5 text-sm">
          {(["firstValue", "activated", "active", "retention", "mrr", "billed", "ai"] as const).map(
            (k) => (
              <li key={k}>{t(`definitions.${k}`, { days: ACTIVATION_DAYS })}</li>
            ),
          )}
        </ul>
      </Card>
    </main>
  );
}
