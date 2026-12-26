import "server-only";
import { z } from "zod";
import { hasPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { askAsJson } from "@/modules/assistant/documents";
import { connectedAssistant } from "@/modules/assistant/service";
import { businessDate } from "@/modules/inventory/rules";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withinLimit } from "@/modules/usage/service";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import {
  businessRuleViolation,
  conflict,
  forbidden,
  notFound,
  validationFailed,
} from "@/server/errors";
import {
  MATERIAL_SCHEMA,
  materialSchema,
  materialSystemPrompt,
  parseMaterial,
  questionSchema,
  scoreQuiz,
  type QuestionInput,
} from "./material-rules";
import { expiryFor } from "./rules";
import { canViewTraining } from "./service";

/**
 * Course material and quizzes (DECISIONS.md ADR-313). Organization-wide
 * training managers write a course's material and quiz as a draft version, or
 * have the assistant draft it from approved food safety documents; someone
 * other than whoever last changed it approves it. Staff read the approved
 * material and answer its quiz from My training. A pass is recorded as the
 * course's completion only for online courses; other courses still need the
 * session or an external record.
 */

const canManage = (ctx: TenantContext) => hasPermission(ctx.grants, "training.manage");
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

async function audit(
  tx: Tx,
  ctx: TenantContext,
  id: string,
  action: string,
  changes: Record<string, unknown> = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `course_material.${action}`,
    entityType: "course_material",
    entityId: id,
    changes,
  });
}

async function loadCourse(tx: Tx, ctx: TenantContext, courseId: string) {
  const c = await tx.trainingCourse.findFirst({
    where: { organizationId: ctx.organizationId, id: courseId },
    select: {
      id: true,
      code: true,
      name: true,
      delivery: true,
      validityMonths: true,
      archivedAt: true,
    },
  });
  if (!c) throw notFound("Course");
  return c;
}

async function insertQuestions(
  tx: Tx,
  ctx: TenantContext,
  materialId: string,
  list: QuestionInput[],
  from = 0,
) {
  for (const [i, q] of list.entries())
    await tx.quizQuestion.create({
      data: {
        organizationId: ctx.organizationId,
        materialId,
        position: from + i + 1,
        prompt: q.prompt,
        options: q.options,
        correctOption: q.correctOption,
        explanation: q.explanation ?? null,
      },
    });
}

async function createDraftInTx(
  tx: Tx,
  ctx: TenantContext,
  courseId: string,
  v: { content: string; passPercent: number },
  questions: QuestionInput[] | "COPY_APPROVED",
  sourceVersionIds: string[] = [],
) {
  const course = await loadCourse(tx, ctx, courseId);
  if (course.archivedAt) throw businessRuleViolation("COURSE_ARCHIVED", "The course is archived");
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`material:${ctx.organizationId}:${courseId}`}))`;
  const versions = await tx.courseMaterial.findMany({
    where: { organizationId: ctx.organizationId, courseId },
    select: { id: true, versionNo: true, status: true },
    orderBy: { versionNo: "desc" },
  });
  if (versions.some((m) => m.status === "DRAFT"))
    throw conflict("A draft already exists", { reason: "materialDraftExists" });
  const m = await tx.courseMaterial.create({
    data: {
      organizationId: ctx.organizationId,
      courseId,
      versionNo: (versions[0]?.versionNo ?? 0) + 1,
      content: v.content,
      passPercent: v.passPercent,
      sourceVersionIds,
      authorUserId: ctx.userId,
    },
    select: { id: true, versionNo: true },
  });
  let list: QuestionInput[] = [];
  if (questions === "COPY_APPROVED") {
    const approved = versions.find((x) => x.status === "APPROVED");
    if (approved)
      list = (
        await tx.quizQuestion.findMany({
          where: { organizationId: ctx.organizationId, materialId: approved.id },
          orderBy: { position: "asc" },
        })
      ).map((q) => ({
        prompt: q.prompt,
        options: q.options as string[],
        correctOption: q.correctOption,
        explanation: q.explanation ?? undefined,
      }));
  } else list = questions;
  await insertQuestions(tx, ctx, m.id, list);
  await audit(tx, ctx, m.id, "created", {
    course: course.code,
    versionNo: m.versionNo,
    questions: list.length,
  });
  return m;
}

/** Start a new draft version; the approved version's questions are copied in. */
export async function startMaterial(ctx: TenantContext, courseId: string, rawInput: unknown) {
  if (!canManage(ctx)) throw forbidden();
  const parsed = materialSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  return withTenantTx(ctx.organizationId, (tx) =>
    createDraftInTx(tx, ctx, courseId, parsed.data, "COPY_APPROVED"),
  );
}

async function lockDraft(tx: Tx, ctx: TenantContext, materialId: string) {
  if (!canManage(ctx)) throw forbidden();
  await tx.$queryRaw`SELECT 1 FROM "course_materials" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${materialId}::uuid FOR UPDATE`;
  const m = await tx.courseMaterial.findFirst({
    where: { organizationId: ctx.organizationId, id: materialId },
  });
  if (!m) throw notFound("Material");
  if (m.status !== "DRAFT")
    throw businessRuleViolation("MATERIAL_NOT_DRAFT", "Only a draft can be changed");
  return m;
}

/** Every change makes the person who made it the author, who may not approve it. */
const touch = (tx: Tx, ctx: TenantContext, id: string) =>
  tx.courseMaterial.update({ where: { id }, data: { authorUserId: ctx.userId } });

export async function updateMaterial(ctx: TenantContext, materialId: string, rawInput: unknown) {
  const parsed = materialSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const m = await lockDraft(tx, ctx, materialId);
    await tx.courseMaterial.update({
      where: { id: m.id },
      data: { ...parsed.data, authorUserId: ctx.userId },
    });
    await audit(tx, ctx, m.id, "updated", { passPercent: parsed.data.passPercent });
  });
}

export async function addQuestion(ctx: TenantContext, materialId: string, rawInput: unknown) {
  const parsed = questionSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const m = await lockDraft(tx, ctx, materialId);
    const count = await tx.quizQuestion.count({
      where: { organizationId: ctx.organizationId, materialId: m.id },
    });
    if (count >= 40)
      throw businessRuleViolation("TOO_MANY_QUESTIONS", "A quiz holds at most 40 questions");
    const last = await tx.quizQuestion.aggregate({
      where: { organizationId: ctx.organizationId, materialId: m.id },
      _max: { position: true },
    });
    await insertQuestions(tx, ctx, m.id, [parsed.data], last._max.position ?? 0);
    await touch(tx, ctx, m.id);
    await audit(tx, ctx, m.id, "question_added", { prompt: parsed.data.prompt });
  });
}

export async function removeQuestion(ctx: TenantContext, materialId: string, questionId: string) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    const m = await lockDraft(tx, ctx, materialId);
    const q = await tx.quizQuestion.findFirst({
      where: { organizationId: ctx.organizationId, materialId: m.id, id: questionId },
    });
    if (!q) throw notFound("Question");
    // A draft's question has never been answered: attempts only exist on approved versions.
    await tx.quizQuestion.delete({ where: { id: q.id } });
    await touch(tx, ctx, m.id);
    await audit(tx, ctx, m.id, "question_removed", { prompt: q.prompt });
  });
}

/** Someone other than whoever wrote or last changed it approves it; the previous version is superseded. */
export async function approveMaterial(ctx: TenantContext, materialId: string) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    const m = await lockDraft(tx, ctx, materialId);
    if (m.authorUserId === ctx.userId)
      throw businessRuleViolation(
        "MATERIAL_SELF_APPROVAL",
        "Someone other than who wrote or last changed it must approve it",
      );
    const questions = await tx.quizQuestion.count({
      where: { organizationId: ctx.organizationId, materialId: m.id },
    });
    if (questions === 0)
      throw businessRuleViolation("QUIZ_EMPTY", "Add at least one question first");
    const now = new Date();
    await tx.courseMaterial.updateMany({
      where: { organizationId: ctx.organizationId, courseId: m.courseId, status: "APPROVED" },
      data: { status: "SUPERSEDED", supersededAt: now },
    });
    await tx.courseMaterial.update({
      where: { id: m.id },
      data: { status: "APPROVED", approvedAt: now, approvedByUserId: ctx.userId },
    });
    await audit(tx, ctx, m.id, "approved", { versionNo: m.versionNo, questions });
  });
}

// ─── Drafting with the assistant ───

const draftInput = z.object({
  documentIds: z.array(uuidSchema).min(1, { error: "chooseDocument" }).max(5, { error: "tooMany" }),
  language: z.enum(["en", "ar"]).catch("en"),
  questions: z.coerce.number().int().min(3).max(15).catch(8),
  passPercent: z.coerce.number().int().min(1).max(100).catch(80),
});

export async function canDraftMaterialWithAi(ctx: TenantContext) {
  return canManage(ctx) && (await connectedAssistant(ctx.organizationId)) !== null;
}

/**
 * Draft a course's material and quiz from up to five approved food safety
 * documents (ADR-097), with the organization's assistant connection (ADR-122)
 * and metered tokens (ADR-146). It becomes an ordinary draft version, to be
 * corrected and approved by someone other than the person who asked for it.
 */
export async function draftMaterialWithAi(ctx: TenantContext, courseId: string, rawInput: unknown) {
  if (!canManage(ctx)) throw forbidden();
  const parsed = draftInput.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  const sources = await withTenantTx(ctx.organizationId, async (tx) => {
    const course = await loadCourse(tx, ctx, courseId);
    if (
      await tx.courseMaterial.count({
        where: { organizationId: ctx.organizationId, courseId, status: "DRAFT" },
      })
    )
      throw conflict("A draft already exists", { reason: "materialDraftExists" });
    const versions = await tx.fsDocumentVersion.findMany({
      where: {
        organizationId: ctx.organizationId,
        documentId: { in: v.documentIds },
        status: "APPROVED",
      },
      include: { document: { select: { code: true, title: true } } },
    });
    if (versions.length !== new Set(v.documentIds).size)
      throw businessRuleViolation(
        "SOURCE_NOT_APPROVED",
        "Use only documents with an approved version",
        {
          field: "documentIds",
        },
      );
    return { course, versions };
  });
  const assistant = await connectedAssistant(ctx.organizationId);
  if (!assistant)
    throw businessRuleViolation("ASSISTANT_NOT_CONNECTED", "The assistant is not switched on");
  if (!(await withinLimit(ctx.organizationId, "aiTokensPerMonth")))
    throw businessRuleViolation("USAGE_LIMIT_REACHED", "The monthly AI limit is reached");
  const docs = sources.versions
    .map(
      (d) =>
        `<document code="${d.document.code}" title="${d.document.title}" version="${d.version}">\n${d.content}\n</document>`,
    )
    .join("\n\n");
  const result = await askAsJson(ctx.organizationId, assistant, {
    system: materialSystemPrompt(v.language, v.questions),
    schema: MATERIAL_SCHEMA,
    instruction: `Write training material and a quiz for the course "${sources.course.name}" from these approved documents:\n\n${docs}`,
    parse: parseMaterial,
    declined: "The model declined to draft this.",
    tooLong: "The draft was too long.",
  });
  if (!result.read)
    throw businessRuleViolation("AI_DRAFT_FAILED", result.error ?? "No draft", {
      field: "documentIds",
    });
  const d = result.read;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const m = await createDraftInTx(
      tx,
      ctx,
      courseId,
      { content: d.content, passPercent: v.passPercent },
      d.questions.map((q) => ({
        prompt: q.prompt,
        options: q.options,
        correctOption: q.correctOption,
        explanation: q.explanation || undefined,
      })),
      sources.versions.map((x) => x.id),
    );
    await tx.aiDraft.create({
      data: {
        organizationId: ctx.organizationId,
        kind: "COURSE_MATERIAL",
        entityId: m.id,
        request: `${sources.course.code}: ${sources.versions.map((x) => `${x.document.code} v${x.version}`).join(", ")}`,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        verifyPoints: d.verifyPoints,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "ai_draft.created",
      entityType: "course_material",
      entityId: m.id,
      changes: { kind: "COURSE_MATERIAL", model: result.model },
    });
    return m;
  });
}

/** Choices for drafting: documents with an approved version. */
export async function approvedDocumentOptions(ctx: TenantContext) {
  if (!canManage(ctx)) return [];
  return withTenantTx(ctx.organizationId, async (tx) =>
    (
      await tx.fsDocument.findMany({
        where: { organizationId: ctx.organizationId, versions: { some: { status: "APPROVED" } } },
        select: { id: true, code: true, title: true },
        orderBy: { code: "asc" },
        take: 300,
      })
    ).map((d) => ({ value: d.id, label: `${d.code} — ${d.title}` })),
  );
}

// ─── For managers ───

export async function courseMaterial(ctx: TenantContext, courseId: string) {
  if (!canViewTraining(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const course = await loadCourse(tx, ctx, courseId);
    const versions = await tx.courseMaterial.findMany({
      where: {
        organizationId: ctx.organizationId,
        courseId,
        status: { in: ["DRAFT", "APPROVED"] },
      },
      include: { questions: { orderBy: { position: "asc" } } },
    });
    const draft = versions.find((m) => m.status === "DRAFT") ?? null;
    const approved = versions.find((m) => m.status === "APPROVED") ?? null;
    const ai = draft
      ? await tx.aiDraft.findFirst({
          where: {
            organizationId: ctx.organizationId,
            kind: "COURSE_MATERIAL",
            entityId: draft.id,
          },
          select: { model: true, verifyPoints: true, request: true },
        })
      : null;
    const attempts = approved
      ? await tx.quizAttempt.groupBy({
          by: ["passed"],
          where: { organizationId: ctx.organizationId, materialId: approved.id },
          _count: { _all: true },
        })
      : [];
    const manage = canManage(ctx);
    return {
      course,
      draft,
      approved,
      ai: ai ? { ...ai, verifyPoints: ai.verifyPoints as string[] } : null,
      attempts: {
        passed: attempts.find((a) => a.passed)?._count._all ?? 0,
        failed: attempts.find((a) => !a.passed)?._count._all ?? 0,
      },
      can: {
        manage,
        approve: manage && draft !== null && draft.authorUserId !== ctx.userId,
      },
    };
  });
}

// ─── For staff ───

async function me(tx: Tx, ctx: TenantContext) {
  const e = await tx.employee.findFirst({
    where: { organizationId: ctx.organizationId, userId: ctx.userId },
    select: { id: true },
  });
  if (!e) throw forbidden();
  return e;
}

/** The approved material and its quiz for the person, without the answers. */
export async function myCourseQuiz(ctx: TenantContext, courseId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const e = await me(tx, ctx);
    const course = await loadCourse(tx, ctx, courseId);
    const m = await tx.courseMaterial.findFirst({
      where: { organizationId: ctx.organizationId, courseId, status: "APPROVED" },
      include: { questions: { orderBy: { position: "asc" } } },
    });
    if (!m) throw notFound("Material");
    const attempts = await tx.quizAttempt.findMany({
      where: { organizationId: ctx.organizationId, employeeId: e.id, material: { courseId } },
      select: {
        id: true,
        scorePercent: true,
        passed: true,
        createdAt: true,
        trainingRecordId: true,
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    return {
      course,
      material: {
        id: m.id,
        versionNo: m.versionNo,
        content: m.content,
        passPercent: m.passPercent,
      },
      questions: m.questions.map((q) => ({
        id: q.id,
        prompt: q.prompt,
        options: q.options as string[],
      })),
      attempts,
      countsAsCompletion: course.delivery === "ONLINE",
    };
  });
}

/** Courses with approved material, for My training. */
export async function myQuizCourses(ctx: TenantContext) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    await me(tx, ctx);
    return tx.trainingCourse.findMany({
      where: {
        organizationId: ctx.organizationId,
        archivedAt: null,
        materials: { some: { status: "APPROVED" } },
      },
      select: { id: true, code: true, name: true, nameAr: true, delivery: true },
      orderBy: { code: "asc" },
    });
  });
}

/**
 * Score the person's answers against the approved version. On an online
 * course a pass records the completion (source QUIZ), once a day.
 */
export async function submitQuiz(
  ctx: TenantContext,
  courseId: string,
  materialId: string,
  rawAnswers: unknown,
) {
  const answers = z
    .record(z.string(), z.coerce.number().int().min(0).max(4))
    .catch({})
    .parse(rawAnswers);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const e = await me(tx, ctx);
    const course = await loadCourse(tx, ctx, courseId);
    const m = await tx.courseMaterial.findFirst({
      where: { organizationId: ctx.organizationId, courseId, status: "APPROVED" },
      include: { questions: true },
    });
    if (!m) throw notFound("Material");
    // The quiz changed while it was open: answer the new version.
    if (m.id !== materialId)
      throw businessRuleViolation("QUIZ_CHANGED", "The quiz was updated; open it again");
    const unanswered = m.questions.filter((q) => answers[q.id] === undefined).length;
    if (unanswered)
      throw businessRuleViolation("QUIZ_INCOMPLETE", "Answer every question", {
        count: unanswered,
      });
    const score = scoreQuiz(m.questions, answers, m.passPercent);
    let recordId: string | null = null;
    if (score.passed && course.delivery === "ONLINE") {
      const today = businessDate(ctx.timeZone);
      const existing = await tx.trainingRecord.findFirst({
        where: {
          organizationId: ctx.organizationId,
          employeeId: e.id,
          courseId,
          source: "QUIZ",
          completedOn: asDate(today),
          voidedAt: null,
        },
        select: { id: true },
      });
      if (existing) recordId = existing.id;
      else {
        const expires = expiryFor(today, course.validityMonths);
        recordId = (
          await tx.trainingRecord.create({
            data: {
              organizationId: ctx.organizationId,
              employeeId: e.id,
              courseId,
              completedOn: asDate(today),
              expiresOn: expires ? asDate(expires) : null,
              source: "QUIZ",
              note: `Quiz v${m.versionNo}: ${score.scorePercent}%`,
              recordedByUserId: ctx.userId,
            },
            select: { id: true },
          })
        ).id;
      }
    }
    const attempt = await tx.quizAttempt.create({
      data: {
        organizationId: ctx.organizationId,
        materialId: m.id,
        employeeId: e.id,
        answers,
        correctCount: score.correctCount,
        total: score.total,
        scorePercent: score.scorePercent,
        passed: score.passed,
        trainingRecordId: recordId,
      },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "quiz.submitted",
      entityType: "course_material",
      entityId: m.id,
      changes: {
        course: course.code,
        score: score.scorePercent,
        passed: score.passed,
        recorded: recordId !== null,
      },
    });
    return {
      attemptId: attempt.id,
      ...score,
      recorded: recordId !== null,
      // What was wrong, with the explanation, so the person can learn from it.
      review: m.questions
        .filter((q) => answers[q.id] !== q.correctOption)
        .sort((a, b) => a.position - b.position)
        .map((q) => ({
          prompt: q.prompt,
          answer: (q.options as string[])[q.correctOption],
          explanation: q.explanation,
        })),
    };
  });
}

/** One of the person's own attempts: the score and what was wrong, with the right answer. */
export async function myAttemptReview(ctx: TenantContext, attemptId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const e = await me(tx, ctx);
    const a = await tx.quizAttempt.findFirst({
      where: { organizationId: ctx.organizationId, id: attemptId, employeeId: e.id },
      include: { material: { include: { questions: { orderBy: { position: "asc" } } } } },
    });
    if (!a) throw notFound("Attempt");
    const answers = a.answers as Record<string, number>;
    return {
      scorePercent: a.scorePercent.toFixed(2),
      passed: a.passed,
      recorded: a.trainingRecordId !== null,
      correctCount: a.correctCount,
      total: a.total,
      review: a.material.questions
        .filter((q) => answers[q.id] !== q.correctOption)
        .map((q) => ({
          prompt: q.prompt,
          answer: (q.options as string[])[q.correctOption],
          explanation: q.explanation,
        })),
    };
  });
}
