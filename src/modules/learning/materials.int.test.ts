import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { approveFsDocument, createFsDocument } from "@/modules/foodsafety/documents";
import { createEmployee } from "@/modules/hr/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  addQuestion,
  approveMaterial,
  courseMaterial,
  draftMaterialWithAi,
  myCourseQuiz,
  myQuizCourses,
  removeQuestion,
  startMaterial,
  submitQuiz,
  updateMaterial,
} from "./materials";
import { createCourse, myTraining } from "./service";

/** Course material and quizzes (ADR-313). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let ops: TenantContext;
let cook: TenantContext;
let online: string;
let inPerson: string;
const calls: MessageCreateParamsNonStreaming[] = [];
let replies: Array<Partial<BetaMessage>> = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const next = replies.shift();
    if (!next) throw new Error("no reply scripted");
    return {
      id: `msg_${calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 900, output_tokens: 700 },
      content: [],
      ...next,
    } as BetaMessage;
  },
};
const json = (value: unknown): Partial<BetaMessage> => ({
  content: [
    { type: "text", text: JSON.stringify(value), citations: null },
  ] as BetaMessage["content"],
});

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

const q = (prompt: string, correct: string) => ({
  prompt,
  option1: "Before",
  option2: "After",
  option3: "Never",
  correct,
});

beforeAll(async () => {
  ({ ctx } = await createTenant("materials"));
  setTestAssistantClient(fake);
  ops = (await addMember(ctx, "operations_manager", {}, "materials-ops")).ctx;
  const branch = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  const member = await addMember(ctx, "cashier", {}, "materials-cook");
  await createEmployee(ctx, {
    firstName: "Amal",
    lastName: "Test",
    jobTitle: "Line cook",
    branchId: branch,
    employmentType: "FULL_TIME",
    hireDate: addDays(businessDate(ctx.timeZone), -30),
    userId: member.user.id,
  });
  cook = member.ctx;
  online = (
    await createCourse(ctx, {
      code: "HW-1",
      name: "Hand washing",
      category: "HYGIENE",
      delivery: "ONLINE",
      validityMonths: "12",
    })
  ).id;
  inPerson = (
    await createCourse(ctx, {
      code: "FH-1",
      name: "Food hygiene",
      category: "FOOD_SAFETY",
      delivery: "IN_PERSON",
    })
  ).id;
});
afterAll(() => setTestAssistantClient(null));

describe("course material and quizzes (ADR-313)", () => {
  let draftId: string;

  it("is written as a draft and approved only by someone other than its last editor", async () => {
    draftId = (
      await startMaterial(ctx, online, { content: "Wash hands for 20 seconds.", passPercent: "60" })
    ).id;
    await expectRule(
      startMaterial(ctx, online, { content: "x", passPercent: "60" }),
      "materialDraftExists",
    );
    await expectRule(approveMaterial(ops, draftId), "QUIZ_EMPTY");
    await addQuestion(ctx, draftId, q("When do you wash hands?", "1"));
    await addQuestion(ctx, draftId, q("When do you wash hands after the toilet?", "2"));
    await addQuestion(ctx, draftId, q("When may you skip it?", "3"));
    await expectRule(approveMaterial(ctx, draftId), "MATERIAL_SELF_APPROVAL");
    // The approver edits it: now they are its author, and the first person approves.
    await updateMaterial(ops, draftId, {
      content: "Wash hands for at least 20 seconds.",
      passPercent: "60",
    });
    await expectRule(approveMaterial(ops, draftId), "MATERIAL_SELF_APPROVAL");
    await approveMaterial(ctx, draftId);
    await expectRule(addQuestion(ctx, draftId, q("Late", "1")), "MATERIAL_NOT_DRAFT");
    const view = await courseMaterial(ctx, online);
    expect(view.approved?.versionNo).toBe(1);
    expect(view.approved?.questions).toHaveLength(3);
  });

  it("lets staff take the quiz without seeing the answers; a pass on an online course records completion", async () => {
    expect((await myQuizCourses(cook)).map((c) => c.code)).toEqual(["HW-1"]);
    const quiz = await myCourseQuiz(cook, online);
    expect(quiz.questions[0]).not.toHaveProperty("correctOption");
    const [a, b, c] = quiz.questions.map((x) => x.id);
    await expectRule(submitQuiz(cook, online, quiz.material.id, { [a]: "0" }), "QUIZ_INCOMPLETE");
    const fail = await submitQuiz(cook, online, quiz.material.id, { [a]: "0", [b]: "0", [c]: "0" });
    expect(fail).toMatchObject({
      correctCount: 1,
      scorePercent: "33.33",
      passed: false,
      recorded: false,
    });
    expect(fail.review.map((r) => r.answer)).toEqual(["After", "Never"]);
    const pass = await submitQuiz(cook, online, quiz.material.id, { [a]: "0", [b]: "1", [c]: "0" });
    expect(pass).toMatchObject({ scorePercent: "66.67", passed: true, recorded: true });
    // A second pass the same day reuses the record.
    await submitQuiz(cook, online, quiz.material.id, { [a]: "0", [b]: "1", [c]: "2" });
    const mine = await myTraining(cook);
    expect(mine.records.filter((r) => r.course.code === "HW-1")).toHaveLength(1);
    expect((await courseMaterial(ctx, online)).attempts).toEqual({ passed: 2, failed: 1 });
  });

  it("asks staff to reopen a quiz that changed, and copies questions into a new version", async () => {
    const old = (await myCourseQuiz(cook, online)).material.id;
    const v2 = await startMaterial(ops, online, { content: "Version 2", passPercent: "60" });
    const draft = (await courseMaterial(ctx, online)).draft!;
    expect(draft.questions).toHaveLength(3);
    await removeQuestion(ops, v2.id, draft.questions[2].id);
    await approveMaterial(ctx, v2.id);
    await expectRule(submitQuiz(cook, online, old, {}), "QUIZ_CHANGED");
  });

  it("does not record completion for a course taught in person", async () => {
    const m = await startMaterial(ctx, inPerson, { content: "Hygiene basics.", passPercent: "50" });
    await addQuestion(ctx, m.id, q("When?", "1"));
    await approveMaterial(ops, m.id);
    const quiz = await myCourseQuiz(cook, inPerson);
    const r = await submitQuiz(cook, inPerson, quiz.material.id, { [quiz.questions[0].id]: "0" });
    expect(r).toMatchObject({ passed: true, recorded: false });
  });

  it("drafts material and a quiz only from approved documents, as a draft for another person to approve", async () => {
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
    const course = (
      await createCourse(ctx, {
        code: "ALG-1",
        name: "Allergens",
        category: "ALLERGENS",
        delivery: "ONLINE",
      })
    ).id;
    const doc = await createFsDocument(ctx, {
      code: "SOP-ALG",
      title: "Allergen handling",
      type: "SOP",
      branchId: "",
      content: "Keep allergen ingredients in labelled, closed containers on the bottom shelf.",
    });
    await expectRule(
      draftMaterialWithAi(ctx, course, { documentIds: [doc.id] }),
      "SOURCE_NOT_APPROVED",
    );
    await approveFsDocument(ops, doc.id, {
      effectiveFrom: businessDate(ctx.timeZone),
      reviewDueOn: "2030-01-01",
    });
    replies = [
      json({
        content:
          "Allergen ingredients are kept in labelled, closed containers on the bottom shelf.",
        questions: [
          {
            prompt: "Where are allergens kept?",
            options: ["Top shelf", "Bottom shelf"],
            correctOption: 1,
            explanation: "Storage",
          },
          { prompt: "Broken", options: ["A", "B"], correctOption: 7, explanation: "" },
        ],
        verifyPoints: ["Check the shelf layout at each branch."],
      }),
    ];
    const m = await draftMaterialWithAi(ops, course, {
      documentIds: [doc.id],
      questions: "5",
      passPercent: "80",
    });
    const sent = JSON.stringify(calls.at(-1));
    expect(sent).toContain("bottom shelf");
    expect(sent).toContain("Use only the organization's approved documents");
    const view = await courseMaterial(ctx, course);
    expect(view.draft).toMatchObject({
      id: m.id,
      passPercent: 80,
      status: "DRAFT",
      authorUserId: ops.userId,
    });
    expect(view.draft?.questions.map((x) => x.prompt)).toEqual(["Where are allergens kept?"]);
    expect(view.ai?.verifyPoints).toEqual(["Check the shelf layout at each branch."]);
    expect(view.can.approve).toBe(true);
    await expectRule(approveMaterial(ops, m.id), "MATERIAL_SELF_APPROVAL");
    const row = await getDb().courseMaterial.findUniqueOrThrow({ where: { id: m.id } });
    expect((row.sourceVersionIds as string[]).length).toBe(1);
  });
});
