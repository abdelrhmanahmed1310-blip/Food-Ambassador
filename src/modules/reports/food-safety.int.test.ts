import { beforeAll, describe, expect, it } from "vitest";
import { controlTower } from "@/modules/controltower/service";
import {
  addTemplateQuestion,
  createAuditTemplate,
  saveAuditAnswers,
} from "@/modules/foodsafety/audit-templates";
import {
  getSample,
  markSampleSent,
  planSample,
  recordSampleResults,
} from "@/modules/foodsafety/lab";
import {
  addCorrectiveAction,
  getNonConformance,
  raiseNonConformance,
  recordContainment,
} from "@/modules/foodsafety/nonconformances";
import { completeAudit, getAudit, planAudit } from "@/modules/foodsafety/quality";
import { businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { renderReport } from "@/server/pdf/report";
import { createTenant } from "../../../test/support/factories";
import {
  auditReport,
  controlTowerReport,
  labSampleReport,
  nonConformanceReport,
  type ReportFrame,
} from "./food-safety";
import { reportFrame } from "./frame";

/** Branded food safety reports (ADR-314). */

let ctx: TenantContext;
let cairo: string;
let frame: ReportFrame;
/** A translator that fails on a key built from a missing value (e.g. "rcaMethods.null"). */
const t = (k: string, v?: Record<string, string | number>) => {
  if (/\.(null|undefined)$/.test(k)) throw new Error(`Looked up ${k}`);
  return v ? `${k} ${JSON.stringify(v)}` : k;
};
const fmt = {
  date: (d: Date) => d.toISOString().slice(0, 10),
  dateTime: (d: Date) => d.toISOString(),
  number: (v: { toString(): string }) => v.toString(),
  money: (v: { toString(): string }, c: string) => `${v.toString()} ${c}`,
};
const facts = (r: ReturnType<typeof auditReport>, heading: string) =>
  Object.fromEntries(r.sections.find((s) => s.heading === heading)?.facts ?? []);
const isPdf = async (r: ReturnType<typeof auditReport>) =>
  Buffer.from((await renderReport(r)).slice(0, 5)).toString() === "%PDF-";
/** Pages in a rendered PDF (pdfkit writes one /Type /Page object per page). */
const pages = async (r: ReturnType<typeof auditReport>) =>
  (
    Buffer.from(await renderReport(r))
      .toString("latin1")
      .match(/\/Type \/Page\b/g) ?? []
  ).length;

beforeAll(async () => {
  ({ ctx } = await createTenant("fs-reports"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  frame = await reportFrame(ctx, "en");
});

describe("branded food safety reports (ADR-314)", () => {
  it("frames each report with the organization, who generated it, and what it is not", async () => {
    expect(frame.organization.name).toBeTruthy();
    const data = await controlTower(ctx);
    const r = controlTowerReport(data, frame, t, fmt);
    expect(r.notice).toContain("fsReports.towerNotice");
    expect(r.notice).toContain("fsReports.noticeCommon");
    expect(r.generated).toEqual({
      label: "fsReports.generated",
      value: expect.stringContaining(frame.generatedBy),
    });
    // Missing data stays "no data", never zero.
    expect(r.sections[0].table!.rows.some((row) => row[1] === "controlTower.noData")).toBe(true);
    expect(await isPdf(r)).toBe(true);
    expect(await isPdf({ ...r, language: "ar", title: "تقرير برج المراقبة" })).toBe(true);
  });

  it("reports an audit: the calculated score, the auditor's result, answers and findings", async () => {
    const today = businessDate(ctx.timeZone);
    const template = (
      await createAuditTemplate(ctx, { code: "HYG", name: "Hygiene", passMark: "80" })
    ).id;
    const q1 = (
      await addTemplateQuestion(ctx, template, {
        section: "Hygiene",
        text: "Hands washed",
        weight: "1",
        critical: "",
      })
    ).id;
    const q2 = (
      await addTemplateQuestion(ctx, template, {
        section: "Storage",
        text: "Raw below cooked",
        weight: "1",
        critical: "",
      })
    ).id;
    const { id } = await planAudit(ctx, {
      branchId: cairo,
      type: "INTERNAL",
      auditor: "QA lead",
      scope: "Kitchen",
      plannedOn: today,
      templateId: template,
    });
    await saveAuditAnswers(ctx, id, {
      answers: [
        { questionId: q1, answer: "YES" },
        { questionId: q2, answer: "NO", note: "Raw chicken on top shelf" },
      ],
    });
    await completeAudit(ctx, id, { conductedOn: today, result: "Grade B" });
    const r = auditReport(await getAudit(ctx, id), frame, t, fmt);
    const f = facts(r, "fsReports.summary");
    // Each fact is its own cell: no words mixed with numbers (Arabic reports read correctly).
    expect(f["fsReports.score"]).toBe("50%");
    expect(f["fsReports.outcome"]).toBe("fsReports.notPassed");
    expect(f["fsReports.scoreBasis"]).toBe("fsReports.calculatedFromAnswers");
    expect(f["fsReports.result"]).toBe("Grade B");
    expect(f["fsReports.resultBasis"]).toBe("fsReports.asReportedByAuditor");
    expect(r.sections.find((s) => s.heading === "fsReports.answers")!.table!.rows).toEqual([
      ["Hygiene", "Hands washed", "", "auditTemplates.answers.YES", "—"],
      ["Storage", "Raw below cooked", "", "auditTemplates.answers.NO", "Raw chicken on top shelf"],
    ]);
    expect(r.sections.find((s) => s.heading === "fsReports.findings")!.table!.rows).toHaveLength(1);
    expect(await isPdf(r)).toBe(true);
  });

  it("reports a non-conformance with its CAPA record, and says when it is still open", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Walk-in at 9 °C",
      description: "Door left open overnight",
      severity: "HIGH",
    });
    await recordContainment(ctx, nc.id, {
      containment: "Stock moved to the spare fridge and held",
    });
    await addCorrectiveAction(ctx, nc.id, { description: "Fit a door alarm", kind: "PREVENTIVE" });
    const r = nonConformanceReport(await getNonConformance(ctx, nc.id), frame, t, fmt);
    expect(r.reference).toBe(nc.number);
    expect(r.sections.find((s) => s.heading === "fsReports.containment")!.paragraphs).toEqual([
      "Stock moved to the spare fridge and held",
    ]);
    expect(
      r.sections.find((s) => s.heading === "fsReports.actions")!.table!.rows[0].slice(0, 2),
    ).toEqual(["foodSafety.actionKinds.PREVENTIVE", "Fit a door alarm"]);
    expect(r.sections.find((s) => s.heading === "fsReports.closure")!.paragraphs).toEqual([
      "fsReports.stillOpen",
    ]);
    expect(await isPdf(r)).toBe(true);
    // A short report fits one page: the footer never spills onto another.
    expect(await pages(r)).toBe(1);
  });

  it("reports a lab sample with results as the laboratory reported them", async () => {
    const today = businessDate(ctx.timeZone);
    const s = await planSample(ctx, {
      branchId: cairo,
      sampleType: "SURFACE_SWAB",
      description: "Slicer blade",
      laboratory: "City Lab",
      plannedOn: today,
    });
    await markSampleSent(ctx, s.id, { sentOn: today, labReference: "CL-1" });
    await recordSampleResults(ctx, s.id, {
      results: [{ parameter: "Listeria spp.", resultText: "Not detected", labOutcome: "PASS" }],
    });
    const r = labSampleReport(await getSample(ctx, s.id), frame, t, fmt);
    expect(r.sections.find((x) => x.heading === "fsReports.results")!.table!.rows).toEqual([
      ["Listeria spp.", "Not detected", "—", "lab.outcomes.PASS", "lab.sources.LAB"],
    ]);
    expect(r.notice).toContain("fsReports.labNotice");
    expect(await isPdf(r)).toBe(true);
  });
});
