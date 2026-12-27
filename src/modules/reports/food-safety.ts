import "server-only";
import type { controlTower } from "@/modules/controltower/service";
import type { getSample } from "@/modules/foodsafety/lab";
import type { getNonConformance } from "@/modules/foodsafety/nonconformances";
import type { getAudit } from "@/modules/foodsafety/quality";
import type { ReportInput, ReportSection } from "@/server/pdf/report";

/**
 * Branded food safety reports (DECISIONS.md ADR-314) as report content: an
 * audit, a non-conformance with its CAPA record, a lab sample, and the
 * Control Tower. Each reproduces the organization's records as they stand;
 * nothing is added, and each figure says whether it was recorded, calculated
 * or reported by someone else (an auditor, a laboratory). As in ADR-089, no
 * cell mixes words with numbers or names: each fact is its own cell, so
 * Arabic reports read correctly.
 */

type Tr = (key: string, values?: Record<string, string | number>) => string;
type Num = { toString(): string };
type Facts = Array<[string, string]>;

export interface ReportFormat {
  date: (d: Date) => string;
  dateTime: (d: Date) => string;
  number: (v: Num) => string;
  money: (v: Num, currency: string) => string;
}

export interface ReportFrame {
  language: "en" | "ar";
  organization: { name: string; lines: string[] };
  generatedBy: string;
  generatedAt: Date;
}

const dash = "—";
const or = (v: string | null | undefined) => (v && v.trim() ? v : dash);
/** Facts only when there is a value; built lazily so nothing is looked up for a missing one. */
const when = (cond: unknown, rows: () => Facts): Facts => (cond ? rows() : []);

function frame(
  f: ReportFrame,
  t: Tr,
  fmt: ReportFormat,
  notice: string,
  title: string,
  reference: string,
  sections: ReportSection[],
): ReportInput {
  return {
    title,
    reference,
    language: f.language,
    organization: f.organization,
    generated: {
      label: t("fsReports.generated"),
      value: `${fmt.dateTime(f.generatedAt)} · ${f.generatedBy}`,
    },
    notice: `${notice} ${t("fsReports.noticeCommon")}`,
    sections,
  };
}

// ─── Audit ───

export function auditReport(
  data: Awaited<ReturnType<typeof getAudit>>,
  f: ReportFrame,
  t: Tr,
  fmt: ReportFormat,
): ReportInput {
  const a = data.audit;
  const sections: ReportSection[] = [
    {
      heading: t("fsReports.summary"),
      facts: [
        [t("fsReports.auditType"), t(`audits.types.${a.type}`)],
        [t("fsReports.status"), t(`audits.statuses.${a.status}`)],
        [t("fsReports.branch"), `${a.branch.code} — ${a.branch.name}`],
        ...when(a.supplier, () => [
          [t("fsReports.supplier"), `${a.supplier?.code} — ${a.supplier?.name}`],
        ]),
        [t("fsReports.auditor"), a.auditor],
        [t("fsReports.scope"), a.scope],
        [t("fsReports.plannedOn"), fmt.date(a.plannedOn)],
        [t("fsReports.conductedOn"), a.conductedOn ? fmt.date(a.conductedOn) : dash],
        ...when(data.template, () => [
          [t("fsReports.template"), `${data.template?.code} — ${data.template?.name}`],
          [t("fsReports.passMark"), `${fmt.number(data.template?.passMark ?? 0)}%`],
        ]),
        ...when(a.score !== null, () => [
          [t("fsReports.score"), `${fmt.number(a.score ?? 0)}%`],
          [
            t("fsReports.outcome"),
            a.knockedOut
              ? t("fsReports.knockedOut")
              : a.passed
                ? t("fsReports.passed")
                : t("fsReports.notPassed"),
          ],
          [t("fsReports.scoreBasis"), t("fsReports.calculatedFromAnswers")],
        ]),
        [t("fsReports.result"), or(a.result)],
        ...when(a.result, () => [[t("fsReports.resultBasis"), t("fsReports.asReportedByAuditor")]]),
      ],
      paragraphs: a.summary ? [a.summary] : [],
    },
  ];
  if (data.template)
    sections.push({
      heading: t("fsReports.answers"),
      table: {
        columns: [
          { label: t("fsReports.section"), width: 17 },
          { label: t("fsReports.question"), width: 39 },
          { label: t("fsReports.critical"), width: 10 },
          { label: t("fsReports.answer"), width: 11 },
          { label: t("fsReports.note"), width: 23 },
        ],
        rows: data.answers.map((x) => [
          x.section,
          x.text,
          x.critical ? t("fsReports.yes") : "",
          t(`auditTemplates.answers.${x.answer}`),
          or(x.note),
        ]),
        empty: t("fsReports.noAnswers"),
      },
    });
  sections.push({
    heading: t("fsReports.findings"),
    table: {
      columns: [
        { label: t("fsReports.severity"), width: 14 },
        { label: t("fsReports.reference"), width: 16 },
        { label: t("fsReports.description"), width: 38 },
        { label: t("fsReports.nonConformance"), width: 18 },
        { label: t("fsReports.ncStatus"), width: 14 },
      ],
      rows: a.findings.map((x) => [
        t(`audits.severities.${x.severity}`),
        or(x.reference),
        x.description,
        x.nonConformance?.number ?? dash,
        x.nonConformance ? t(`foodSafety.ncStatuses.${x.nonConformance.status}`) : dash,
      ]),
      empty: t("fsReports.noFindings"),
    },
  });
  return frame(
    f,
    t,
    fmt,
    t("fsReports.auditNotice"),
    t("fsReports.auditTitle"),
    a.number,
    sections,
  );
}

// ─── Non-conformance and CAPA ───

export function nonConformanceReport(
  nc: Awaited<ReturnType<typeof getNonConformance>>,
  f: ReportFrame,
  t: Tr,
  fmt: ReportFormat,
): ReportInput {
  const detail = (nc.rcaDetail ?? {}) as {
    whys?: string[];
    causes?: Record<string, string>;
    notes?: string;
  };
  const at = (d: Date | null) => (d ? fmt.dateTime(d) : dash);
  const sections: ReportSection[] = [
    {
      heading: t("fsReports.summary"),
      facts: [
        [t("fsReports.ncTitle"), nc.title],
        [t("fsReports.branch"), `${nc.branch.code} — ${nc.branch.name}`],
        [t("fsReports.severity"), t(`foodSafety.severities.${nc.severity}`)],
        [t("fsReports.source"), t(`foodSafety.sources.${nc.source}`)],
        [t("fsReports.status"), t(`foodSafety.ncStatuses.${nc.status}`)],
        [t("fsReports.raisedOn"), at(nc.raisedAt)],
        [t("fsReports.raisedBy"), or(nc.names.raisedBy)],
      ],
      paragraphs: [nc.description],
    },
    {
      heading: t("fsReports.containment"),
      facts: when(nc.containedAt, () => [
        [t("fsReports.recordedOn"), at(nc.containedAt)],
        [t("fsReports.recordedBy"), or(nc.names.containedBy)],
      ]),
      paragraphs: [nc.containment ?? t("fsReports.notRecorded")],
    },
    {
      heading: t("fsReports.rootCause"),
      facts: [
        ...when(nc.rcaMethod, () => [
          [t("fsReports.method"), t(`foodSafety.rcaMethods.${nc.rcaMethod}`)],
        ]),
        ...Object.entries(detail.causes ?? {}).map(
          ([k, v]) => [t(`foodSafety.fishbone.${k}`), v] as [string, string],
        ),
      ],
      paragraphs: [
        nc.rootCause ?? t("fsReports.notRecorded"),
        ...(detail.notes ? [detail.notes] : []),
      ],
      ...(detail.whys?.length
        ? {
            table: {
              columns: [
                { label: "#", width: 6 },
                { label: t("fsReports.whyAnswer"), width: 94 },
              ],
              rows: detail.whys.map((w, i) => [String(i + 1), w]),
            },
          }
        : {}),
    },
    {
      heading: t("fsReports.actions"),
      table: {
        columns: [
          { label: t("fsReports.kind"), width: 11 },
          { label: t("fsReports.description"), width: 29 },
          { label: t("fsReports.owner"), width: 12 },
          { label: t("fsReports.dueOn"), width: 10 },
          { label: t("fsReports.status"), width: 12 },
          { label: t("fsReports.done"), width: 13 },
          { label: t("fsReports.verified"), width: 13 },
        ],
        rows: nc.actions.map((x) => [
          t(`foodSafety.actionKinds.${x.kind}`),
          [x.description, x.doneNote, x.verifyNote].filter(Boolean).join("\n• "),
          or(x.owner),
          x.dueOn ? fmt.date(x.dueOn) : dash,
          x.overdue ? t("fsReports.overdue") : t(`foodSafety.actionStatuses.${x.status}`),
          x.doneAt ? `${fmt.date(x.doneAt)}\n${or(x.doneBy)}` : dash,
          x.verifiedAt ? `${fmt.date(x.verifiedAt)}\n${or(x.verifiedBy)}` : dash,
        ]),
        empty: t("fsReports.noActions"),
      },
    },
    {
      heading: t("fsReports.effectiveness"),
      facts: when(nc.effectivenessResult, () => [
        [t("fsReports.result"), t(`foodSafety.effectivenessResults.${nc.effectivenessResult}`)],
        [t("fsReports.checkedOn"), at(nc.effectivenessCheckedAt)],
        [t("fsReports.checkedBy"), or(nc.names.checkedBy)],
      ]),
      paragraphs: nc.effectivenessResult
        ? nc.effectivenessNote
          ? [nc.effectivenessNote]
          : []
        : [t("fsReports.notRecorded")],
    },
    {
      heading: t("fsReports.closure"),
      facts: [
        ...when(nc.closureRequestedAt, () => [
          [t("fsReports.closureRequestedOn"), at(nc.closureRequestedAt)],
          [t("fsReports.closureRequestedBy"), or(nc.names.requestedBy)],
        ]),
        ...when(nc.closedAt, () => [
          [t("fsReports.closedOn"), at(nc.closedAt)],
          [t("fsReports.closedBy"), or(nc.names.closedBy)],
        ]),
      ],
      paragraphs: nc.closedAt ? [or(nc.closeNote)] : [t("fsReports.stillOpen")],
    },
  ];
  return frame(
    f,
    t,
    fmt,
    t("fsReports.ncNotice"),
    t("fsReports.ncReportTitle"),
    nc.number,
    sections,
  );
}

// ─── Lab sample ───

export function labSampleReport(
  data: Awaited<ReturnType<typeof getSample>>,
  f: ReportFrame,
  t: Tr,
  fmt: ReportFormat,
): ReportInput {
  const s = data.sample;
  const sections: ReportSection[] = [
    {
      heading: t("fsReports.summary"),
      facts: [
        [t("fsReports.sampleType"), t(`lab.types.${s.sampleType}`)],
        [t("fsReports.status"), t(`lab.statuses.${s.status}`)],
        [t("fsReports.branch"), `${s.branch.code} — ${s.branch.name}`],
        ...when(s.product, () => [
          [t("fsReports.product"), `${s.product?.sku} — ${s.product?.nameEn}`],
        ]),
        ...when(s.lotCode, () => [[t("fsReports.lot"), s.lotCode ?? ""]]),
        [t("fsReports.description"), s.description],
        [t("fsReports.laboratory"), s.laboratory],
        [t("fsReports.labReference"), or(s.labReference)],
        [t("fsReports.plannedOn"), fmt.date(s.plannedOn)],
        [t("fsReports.sentOn"), s.sentOn ? fmt.date(s.sentOn) : dash],
        [t("fsReports.resultedAt"), s.resultedAt ? fmt.dateTime(s.resultedAt) : dash],
        ...when(s.nonConformance, () => [
          [t("fsReports.nonConformance"), s.nonConformance?.number ?? ""],
          [
            t("fsReports.ncStatus"),
            s.nonConformance ? t(`foodSafety.ncStatuses.${s.nonConformance.status}`) : "",
          ],
        ]),
      ],
    },
    {
      heading: t("fsReports.results"),
      table: {
        columns: [
          { label: t("fsReports.parameter"), width: 28 },
          { label: t("fsReports.resultAsReported"), width: 22 },
          { label: t("fsReports.limits"), width: 16 },
          { label: t("fsReports.outcome"), width: 17 },
          { label: t("fsReports.outcomeBasis"), width: 17 },
        ],
        rows: s.results.map((r) => [
          r.parameter,
          `${r.resultText}${r.unit ? ` ${r.unit}` : ""}`,
          r.specMin !== null || r.specMax !== null
            ? `${r.specMin?.toString() ?? ""} – ${r.specMax?.toString() ?? ""}`
            : dash,
          t(`lab.outcomes.${r.outcome}`),
          t(`lab.sources.${r.outcomeSource}`),
        ]),
        empty: t("fsReports.noResults"),
      },
    },
  ];
  return frame(f, t, fmt, t("fsReports.labNotice"), t("fsReports.labTitle"), s.number, sections);
}

// ─── Control Tower ───

export function controlTowerReport(
  data: Awaited<ReturnType<typeof controlTower>>,
  f: ReportFrame,
  t: Tr,
  fmt: ReportFormat,
): ReportInput {
  const value = (tile: (typeof data.tiles)[number]) =>
    tile.value === null
      ? t("controlTower.noData")
      : tile.unit === "PERCENT"
        ? `${fmt.number(tile.value)}%`
        : tile.unit === "MONEY"
          ? fmt.money(tile.value, tile.currency ?? "")
          : fmt.number(tile.value);
  return frame(f, t, fmt, t("fsReports.towerNotice"), t("fsReports.towerTitle"), data.today, [
    {
      heading: t("fsReports.figures"),
      table: {
        columns: [
          { label: t("fsReports.figure"), width: 38 },
          { label: t("fsReports.value"), width: 17, align: "right" },
          { label: t("fsReports.basis"), width: 16 },
          { label: t("fsReports.periodDays"), width: 12, align: "right" },
          { label: t("fsReports.band"), width: 17 },
        ],
        rows: data.tiles.map((tile) => [
          t(`controlTower.tiles.${tile.key}.label`),
          value(tile),
          t(`controlTower.provenance.${tile.provenance}`),
          tile.days ? String(tile.days) : dash,
          tile.band === "NONE" ? dash : t(`controlTower.bands.${tile.band}`),
        ]),
        empty: t("fsReports.noFigures"),
      },
    },
  ]);
}
