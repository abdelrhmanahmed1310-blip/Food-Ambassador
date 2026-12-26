"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/components/forms/action-state";
import {
  cancelSample,
  markSampleSent,
  planSample,
  recordSampleResults,
} from "@/modules/foodsafety/lab";
import { profileFromLabSample } from "@/modules/nutrition/service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Laboratory samples (ADR-309). */

export async function planSampleAction(orgSlug: string, previous: ActionState, formData: FormData) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await planSample(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/lab-samples/${id}`);
  return state;
}

export async function sampleSentAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    markSampleSent(ctx, id, formValues(formData)),
  );
}

/** Rows sent as results.N.*; rows without a parameter are left out. */
export async function sampleResultsAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  const v = formValues(formData);
  const results: Array<Record<string, string>> = [];
  for (let i = 0; v[`results.${i}.parameter`] !== undefined; i++) {
    if (!v[`results.${i}.parameter`]?.trim()) continue;
    const row: Record<string, string> = {};
    for (const k of [
      "parameter",
      "resultText",
      "value",
      "unit",
      "specMin",
      "specMax",
      "labOutcome",
      "nutrient",
    ])
      row[k] = v[`results.${i}.${k}`] ?? "";
    results.push(row);
  }
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await recordSampleResults(ctx, id, { results });
  });
}

export async function cancelSampleAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    cancelSample(ctx, id, formValues(formData)),
  );
}

/** Use a sample's nutrient results as its product's nutrition values (ADR-312). */
export async function labNutritionAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  let productId = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    productId = (await profileFromLabSample(ctx, id, formValues(formData))).productId;
  });
  if (state.ok) redirect(`/o/${orgSlug}/catalog/products/${productId}/nutrition`);
  return state;
}
