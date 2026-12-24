import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  addTemplateQuestion,
  createAuditTemplate,
  getAuditTemplate,
  removeTemplateQuestion,
  saveAuditAnswers,
} from "./audit-templates";
import { completeAudit, getAudit, planAudit } from "./quality";

/** Audit templates with weighted scoring and knock-out questions (ADR-307). */

let ctx: TenantContext;
let cairo: string;
let templateId: string;
const q: Record<string, string> = {};

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("audit-templates"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
});

describe("audit templates (ADR-307)", () => {
  it("builds a template by organization-wide managers only", async () => {
    templateId = (
      await createAuditTemplate(ctx, { code: "hyg-m", name: "Monthly hygiene", passMark: "85" })
    ).id;
    await expectRule(
      createAuditTemplate(ctx, { code: "HYG-M", name: "Again", passMark: "85" }),
      "codeTaken",
    );
    const lead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
    await expectRule(
      createAuditTemplate(lead.ctx, { code: "X", name: "X", passMark: "80" }),
      "FORBIDDEN",
    );
    for (const [key, section, text, weight, critical] of [
      ["hands", "Hygiene", "Hand-wash stations stocked", "3", ""],
      ["floors", "Hygiene", "Floors clean", "1", ""],
      ["fridge", "Storage", "Raw below cooked", "2", ""],
      ["pests", "Pests", "No sign of pests", "1", "on"],
      ["old", "Storage", "Removed later", "5", ""],
    ] as const)
      q[key] = (await addTemplateQuestion(ctx, templateId, { section, text, weight, critical })).id;
    await removeTemplateQuestion(ctx, templateId, q.old);
    const t = await getAuditTemplate(ctx, templateId);
    expect(t.questions.map((x) => x.text)).toEqual([
      "Hand-wash stations stocked",
      "Floors clean",
      "Raw below cooked",
      "No sign of pests",
    ]);
  });

  it("scores answers, turns each no into a finding, and passes above the mark", async () => {
    const today = businessDate(ctx.timeZone);
    const { id } = await planAudit(ctx, {
      branchId: cairo,
      type: "INTERNAL",
      auditor: "QA lead",
      scope: "Kitchen",
      plannedOn: today,
      templateId,
    });
    await saveAuditAnswers(ctx, id, {
      answers: [
        { questionId: q.hands, answer: "YES" },
        { questionId: q.floors, answer: "NO", note: "Under the fryer" },
      ],
    });
    // Not all answered yet.
    await expectRule(completeAudit(ctx, id, { conductedOn: today }), "AUDIT_INCOMPLETE");
    await saveAuditAnswers(ctx, id, {
      answers: [
        { questionId: q.fridge, answer: "YES" },
        { questionId: q.pests, answer: "YES" },
      ],
    });
    // A later template edit doesn't change what was asked.
    await getDb().auditTemplateQuestion.update({ where: { id: q.hands }, data: { weight: 10 } });
    const live = (await getAudit(ctx, id)).score!;
    expect(live.score).toBe("85.71");
    await completeAudit(ctx, id, { conductedOn: today });
    const done = await getAudit(ctx, id);
    expect(done.audit).toMatchObject({
      status: "COMPLETED",
      knockedOut: false,
      passed: true,
      result: "85.71% — pass",
    });
    expect(done.audit.score?.toString()).toBe("85.71");
    expect(done.audit.findings).toHaveLength(1);
    expect(done.audit.findings[0]).toMatchObject({
      severity: "MINOR",
      reference: "HYG-M · Hygiene",
    });
    expect(done.audit.findings[0].description).toBe("Floors clean — Under the fryer");
    expect(done.audit.findings[0].nonConformance).not.toBeNull();
    await expectRule(saveAuditAnswers(ctx, id, { answers: [] }), "AUDIT_CLOSED");
  });

  it("a failed knock-out question fails the audit and opens a critical issue", async () => {
    const day = addDays(businessDate(ctx.timeZone), -1);
    const { id } = await planAudit(ctx, {
      branchId: cairo,
      type: "INTERNAL",
      auditor: "QA lead",
      scope: "Kitchen",
      plannedOn: day,
      templateId,
    });
    await saveAuditAnswers(ctx, id, {
      answers: [
        { questionId: q.hands, answer: "YES" },
        { questionId: q.floors, answer: "YES" },
        { questionId: q.fridge, answer: "NA" },
        { questionId: q.pests, answer: "NO", note: "Droppings in dry store" },
      ],
    });
    await completeAudit(ctx, id, { conductedOn: day, result: "" });
    const done = await getAudit(ctx, id);
    expect(done.audit).toMatchObject({ knockedOut: true, passed: false });
    expect(done.audit.result).toContain("knock-out failed");
    const finding = done.audit.findings[0];
    expect(finding.severity).toBe("CRITICAL");
    const nc = await getDb().nonConformance.findUniqueOrThrow({
      where: { id: finding.nonConformanceId! },
    });
    expect(nc.severity).toBe("CRITICAL");
  });

  it("refuses a template with no questions, and answers on an audit without one", async () => {
    const empty = (await createAuditTemplate(ctx, { code: "EMPTY", name: "Empty", passMark: "80" }))
      .id;
    const today = businessDate(ctx.timeZone);
    const base = {
      branchId: cairo,
      type: "INTERNAL",
      auditor: "QA",
      scope: "All",
      plannedOn: today,
    };
    await expectRule(planAudit(ctx, { ...base, templateId: empty }), "AUDIT_TEMPLATE_EMPTY");
    const plain = await planAudit(ctx, base);
    await expectRule(saveAuditAnswers(ctx, plain.id, { answers: [] }), "AUDIT_NO_TEMPLATE");
  });
});
