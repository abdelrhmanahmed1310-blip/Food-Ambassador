import type { ReportFrame } from "@/modules/reports/food-safety";
import type { ReportInput } from "@/server/pdf/report";
import type { valueReport } from "./service";

type Tr = (key: string, values?: Record<string, string | number>) => string;
type Fmt = {
  dateTime: (d: Date) => string;
  number: (v: { toString(): string }) => string;
  money: (v: { toString(): string }, currency: string) => string;
};

/** The monthly or annual Value Realization report as a branded PDF (ADR-322). */
export function valuePdf(
  r: Awaited<ReturnType<typeof valueReport>>,
  f: ReportFrame,
  t: Tr,
  fmt: Fmt,
): ReportInput {
  const amounts = (list: Array<{ currency: string; amount: { toString(): string } }>) =>
    list.length ? list.map((a) => fmt.money(a.amount, a.currency)).join(" · ") : "—";
  const label =
    r.period.kind === "YEAR"
      ? t("value.yearLabel", { year: r.period.key })
      : t("value.monthLabel", { month: r.period.key });
  const actualRows =
    r.actual && r.actual.hasSales
      ? r.actual.rows.map((row) => [
          t(`value.actual.${row.key}`),
          row.now === null
            ? "—"
            : row.money
              ? fmt.money(row.now, r.actual!.currency)
              : `${fmt.number(row.now)}%`,
          row.before === null
            ? "—"
            : row.money
              ? fmt.money(row.before, r.actual!.currency)
              : `${fmt.number(row.before)}%`,
          row.change === null
            ? "—"
            : `${row.change.isNegative() ? "" : "+"}${fmt.number(row.change)}%`,
        ])
      : [];
  return {
    title: t("value.reportTitle"),
    reference: label,
    language: f.language,
    organization: f.organization,
    generated: {
      label: t("fsReports.generated"),
      value: `${fmt.dateTime(f.generatedAt)} · ${f.generatedBy}`,
    },
    notice: t("value.reportNotice"),
    sections: [
      {
        heading: t("value.summaryTitle"),
        facts: [
          [t("value.estimatedTitle"), amounts(r.estimated.initiatives)],
          [t("value.fromAgents"), amounts(r.estimated.agents)],
          [t("value.validatedTitle"), amounts(r.validated.initiatives)],
          [t("value.feesTitle"), r.fees.length ? amounts(r.fees) : t("value.noFees")],
          ...r.roi.validated.map(
            (x) =>
              [
                t("value.roiTitle"),
                t("value.roiValidated", { multiple: x.multiple.toString(), currency: x.currency }),
              ] as [string, string],
          ),
        ],
        paragraphs: [t("value.tiersNote")],
      },
      {
        heading: t("value.actualTitle", { period: label }),
        paragraphs: [t("value.actualHint", { previous: r.period.previous.key })],
        table: {
          columns: [
            { label: t("value.measure"), width: 40 },
            { label: t("value.thisPeriod"), width: 22, align: "right" },
            { label: t("value.previousPeriod"), width: 22, align: "right" },
            { label: t("value.change"), width: 16, align: "right" },
          ],
          rows: actualRows,
          empty: t("value.noSales"),
        },
      },
      {
        heading: t("value.complianceTitle"),
        facts: [
          [
            t("value.actionsDoneLabel"),
            `${r.compliance.actionsDone} / ${r.compliance.actionsDonePrev}`,
          ],
          [t("value.ncsClosedLabel"), `${r.compliance.ncsClosed} / ${r.compliance.ncsClosedPrev}`],
          [
            t("value.healthLabel"),
            r.compliance.healthNow === null
              ? "—"
              : `${r.compliance.healthNow.toFixed(1)} / ${r.compliance.healthBefore?.toFixed(1) ?? "—"}`,
          ],
        ],
      },
      {
        heading: t("value.initiativesTitle"),
        table: {
          columns: [
            { label: t("value.initiative"), width: 34 },
            { label: t("value.category"), width: 18 },
            { label: t("value.estimatedPerMonth"), width: 16, align: "right" },
            { label: t("value.validatedPerMonth"), width: 16, align: "right" },
            { label: t("value.months"), width: 16, align: "right" },
          ],
          rows: r.initiatives.map((i) => [
            i.title,
            t(`value.categories.${i.category}`),
            i.estimatedMonthly ? fmt.money(i.estimatedMonthly, i.currency) : "—",
            i.validated && i.validatedMonthly ? fmt.money(i.validatedMonthly, i.currency) : "—",
            String(i.monthsInPeriod),
          ]),
          empty: t("value.noInitiatives"),
        },
      },
    ],
  };
}
