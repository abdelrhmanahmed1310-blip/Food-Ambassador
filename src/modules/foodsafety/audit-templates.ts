import "server-only";
import { z } from "zod";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import {
  businessRuleViolation,
  conflict,
  forbidden,
  notFound,
  validationFailed,
} from "@/server/errors";
import { ANSWERS, questionSchema, templateSchema } from "./audit-score-rules";
import { loadBranch } from "./service";

/**
 * Audit templates (DECISIONS.md ADR-307): reusable checklists with sections,
 * weighted questions and knock-out questions, set by organization-wide food
 * safety managers. An audit planned from a template is answered question by
 * question; the answers keep the question as it was asked.
 */

async function templateAudit(
  tx: Tx,
  ctx: TenantContext,
  action: string,
  id: string,
  changes: object,
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `audit_template.${action}`,
    entityType: "audit_template",
    entityId: id,
    changes: changes as Record<string, unknown>,
  });
}

export async function createAuditTemplate(ctx: TenantContext, rawInput: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = templateSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    if (
      await tx.auditTemplate.count({ where: { organizationId: ctx.organizationId, code: v.code } })
    )
      throw conflict("A template with this code exists", { field: "code", reason: "codeTaken" });
    const t = await tx.auditTemplate.create({
      data: {
        organizationId: ctx.organizationId,
        code: v.code,
        name: v.name,
        description: v.description ?? null,
        passMark: v.passMark,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await templateAudit(tx, ctx, "created", t.id, v);
    return t;
  });
}

async function loadTemplate(tx: Tx, ctx: TenantContext, templateId: string) {
  const t = await tx.auditTemplate.findFirst({
    where: { organizationId: ctx.organizationId, id: templateId, archivedAt: null },
  });
  if (!t) throw notFound("Audit template");
  return t;
}

export async function addTemplateQuestion(
  ctx: TenantContext,
  templateId: string,
  rawInput: unknown,
) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = questionSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const t = await loadTemplate(tx, ctx, templateId);
    const last = await tx.auditTemplateQuestion.aggregate({
      where: { organizationId: ctx.organizationId, templateId: t.id },
      _max: { position: true },
    });
    const q = await tx.auditTemplateQuestion.create({
      data: {
        organizationId: ctx.organizationId,
        templateId: t.id,
        position: (last._max.position ?? 0) + 1,
        ...parsed.data,
      },
      select: { id: true },
    });
    await templateAudit(tx, ctx, "question_added", t.id, { questionId: q.id, ...parsed.data });
    return q;
  });
}

/** A question taken off the template; audits already answered keep it. */
export async function removeTemplateQuestion(
  ctx: TenantContext,
  templateId: string,
  questionId: string,
) {
  assertPermission(ctx.grants, "foodsafety.manage");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const t = await loadTemplate(tx, ctx, templateId);
    const q = await tx.auditTemplateQuestion.findFirst({
      where: {
        organizationId: ctx.organizationId,
        templateId: t.id,
        id: questionId,
        archivedAt: null,
      },
    });
    if (!q) throw notFound("Question");
    await tx.auditTemplateQuestion.update({
      where: { id: q.id },
      data: { archivedAt: new Date() },
    });
    await templateAudit(tx, ctx, "question_removed", t.id, { questionId, text: q.text });
  });
}

export async function listAuditTemplates(ctx: TenantContext) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) throw forbidden();
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.auditTemplate.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      include: { _count: { select: { questions: { where: { archivedAt: null } }, audits: true } } },
      orderBy: { code: "asc" },
    }),
  );
}

export async function getAuditTemplate(ctx: TenantContext, templateId: string) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const t = await loadTemplate(tx, ctx, templateId);
    const questions = await activeQuestionsInTx(tx, ctx.organizationId, t.id);
    return { template: t, questions, canEdit: hasPermission(ctx.grants, "foodsafety.manage") };
  });
}

export function activeQuestionsInTx(tx: Tx, organizationId: string, templateId: string) {
  return tx.auditTemplateQuestion.findMany({
    where: { organizationId, templateId, archivedAt: null },
    orderBy: { position: "asc" },
  });
}

const answersSchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: uuidSchema,
        answer: z.enum(ANSWERS, { error: "invalidOption" }),
        note: z
          .string()
          .trim()
          .max(1000, { error: "tooLong" })
          .optional()
          .transform((v) => (v ? v : null)),
      }),
    )
    .max(500),
});

/**
 * Save answers on a planned audit (any subset; again until it is completed).
 * Each keeps the question's section, text, weight and knock-out as asked now.
 */
export async function saveAuditAnswers(ctx: TenantContext, auditId: string, rawInput: unknown) {
  const parsed = answersSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const a = await tx.audit.findFirst({
      where: { organizationId: ctx.organizationId, id: auditId },
    });
    if (!a || !hasPermission(ctx.grants, "foodsafety.view", { branchId: a.branchId }))
      throw notFound("Audit");
    await loadBranch(tx, ctx, a.branchId, "foodsafety.manage");
    if (a.status !== "PLANNED")
      throw businessRuleViolation("AUDIT_CLOSED", "The audit is completed or cancelled");
    if (!a.templateId)
      throw businessRuleViolation("AUDIT_NO_TEMPLATE", "This audit has no template to answer");
    const questions = new Map(
      (await activeQuestionsInTx(tx, ctx.organizationId, a.templateId)).map((q) => [q.id, q]),
    );
    for (const x of parsed.data.answers) {
      const q = questions.get(x.questionId);
      if (!q) throw notFound("Question");
      const snapshot = {
        position: q.position,
        section: q.section,
        text: q.text,
        weight: q.weight,
        critical: q.critical,
        answer: x.answer,
        note: x.note,
        answeredByUserId: ctx.userId,
        answeredAt: new Date(),
      };
      await tx.auditAnswer.upsert({
        where: {
          organizationId_auditId_questionId: {
            organizationId: ctx.organizationId,
            auditId: a.id,
            questionId: q.id,
          },
        },
        create: {
          organizationId: ctx.organizationId,
          auditId: a.id,
          questionId: q.id,
          ...snapshot,
        },
        update: snapshot,
      });
    }
    await recordAudit(tx, actorOf(ctx), {
      action: "audit.answers_saved",
      entityType: "audit",
      entityId: a.id,
      changes: { number: a.number, answers: parsed.data.answers.length },
    });
  });
}
