"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/components/forms/action-state";
import {
  addQuestion,
  approveMaterial,
  draftMaterialWithAi,
  removeQuestion,
  startMaterial,
  submitQuiz,
  updateMaterial,
} from "@/modules/learning/materials";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Course material and quizzes (ADR-313). */
type S = ActionState;

export async function startMaterialAction(
  orgSlug: string,
  courseId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await startMaterial(ctx, courseId, formValues(formData));
  });
}

export async function updateMaterialAction(
  orgSlug: string,
  id: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    updateMaterial(ctx, id, formValues(formData)),
  );
}

export async function addQuestionAction(
  orgSlug: string,
  id: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    addQuestion(ctx, id, formValues(formData)),
  );
}

export async function removeQuestionAction(
  orgSlug: string,
  id: string,
  questionId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => removeQuestion(ctx, id, questionId));
}

export async function approveMaterialAction(
  orgSlug: string,
  id: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => approveMaterial(ctx, id));
}

export async function draftMaterialAction(
  orgSlug: string,
  courseId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await draftMaterialWithAi(ctx, courseId, {
      ...formValues(formData),
      documentIds: formData.getAll("documentIds").map(String),
    });
  });
}

export async function submitQuizAction(
  orgSlug: string,
  courseId: string,
  materialId: string,
  previous: S,
  formData: FormData,
) {
  const answers: Record<string, string> = {};
  for (const [k, v] of formData.entries())
    if (k.startsWith("answer.")) answers[k.slice("answer.".length)] = String(v);
  let attemptId = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    attemptId = (await submitQuiz(ctx, courseId, materialId, answers)).attemptId;
  });
  if (state.ok) redirect(`/o/${orgSlug}/my/training/${courseId}?attempt=${attemptId}`);
  return state;
}
