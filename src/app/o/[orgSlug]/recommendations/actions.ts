"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  addTask,
  cancelRecommendation,
  completeRecommendation,
  completeTask,
  createRecommendation,
  decideRecommendation,
  verifyEffectiveness,
} from "@/modules/recommendations/service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Recommendations and their tasks (ADR-323). */

const saved = async () => ({ message: (await getTranslations("common"))("savedSuccessfully") });

export async function createRecommendationAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createRecommendation(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/recommendations/${id}`);
  return state;
}

export async function decideRecommendationAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await decideRecommendation(ctx, id, formValues(formData));
    return saved();
  });
}

export async function addTaskAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addTask(ctx, id, formValues(formData));
    return saved();
  });
}

export async function completeTaskAction(
  orgSlug: string,
  taskId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => completeTask(ctx, taskId));
}

export async function completeRecommendationAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => completeRecommendation(ctx, id));
}

export async function cancelRecommendationAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    cancelRecommendation(ctx, id, formValues(formData)),
  );
}

export async function verifyEffectivenessAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await verifyEffectiveness(ctx, id, formValues(formData));
    return saved();
  });
}
