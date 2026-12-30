"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  archivePestDevice,
  createPestDevice,
  raiseNcFromPestCheck,
  recordPestCheck,
} from "@/modules/foodsafety/pest";
import {
  addParameter,
  approveSpecification,
  createSpecification,
  newSpecificationVersion,
  removeParameter,
  updateSpecification,
} from "@/modules/foodsafety/specifications";
import {
  addLine,
  approveAssessment,
  createAssessment,
  removeLine,
  reviseAssessment,
} from "@/modules/foodsafety/vulnerability";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Product specifications (ADR-318), pest control (ADR-319), fraud and defense (ADR-320). */

const saved = async () => ({ message: (await getTranslations("common"))("savedSuccessfully") });

// ─── Specifications ───

export async function createSpecificationAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const v = formValues(formData);
    id = (await createSpecification(ctx, v.productId ?? "", v)).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/specifications/${id}`);
  return state;
}

export async function updateSpecificationAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await updateSpecification(ctx, id, formValues(formData));
    return saved();
  });
}

export async function addParameterAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addParameter(ctx, id, formValues(formData));
    return saved();
  });
}

export async function removeParameterAction(
  orgSlug: string,
  id: string,
  parameterId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    removeParameter(ctx, id, parameterId),
  );
}

export async function approveSpecificationAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await approveSpecification(ctx, id, formValues(formData));
    return saved();
  });
}

export async function newSpecificationVersionAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  let next = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    next = (await newSpecificationVersion(ctx, id)).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/specifications/${next}`);
  return state;
}

// ─── Pest control ───

export async function createPestDeviceAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createPestDevice(ctx, formValues(formData));
    return saved();
  });
}

export async function archivePestDeviceAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => archivePestDevice(ctx, id));
}

export async function recordPestCheckAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await recordPestCheck(ctx, formValues(formData));
    return { message: (await getTranslations("pest"))("checkRecorded") };
  });
}

export async function raiseNcFromPestCheckAction(
  orgSlug: string,
  checkId: string,
  previous: ActionState,
  formData: FormData,
) {
  let ncId = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    ncId = (await raiseNcFromPestCheck(ctx, checkId)).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/non-conformances/${ncId}`);
  return state;
}

// ─── Fraud and defense ───

export async function createAssessmentAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createAssessment(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/vulnerability/${id}`);
  return state;
}

export async function addLineAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addLine(ctx, id, formValues(formData));
    return saved();
  });
}

export async function removeLineAction(
  orgSlug: string,
  id: string,
  lineId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => removeLine(ctx, id, lineId));
}

export async function approveAssessmentAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await approveAssessment(ctx, id, formValues(formData));
    return saved();
  });
}

export async function reviseAssessmentAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  let next = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    next = (await reviseAssessment(ctx, id)).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/vulnerability/${next}`);
  return state;
}
