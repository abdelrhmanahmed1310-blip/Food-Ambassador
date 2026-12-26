"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/components/forms/action-state";
import { addLabelRule, removeLabelRule } from "@/modules/foodsafety/label-checks";
import {
  createRequirement,
  linkRequirement,
  retireRequirement,
  unlinkRequirement,
  updateRequirement,
  verifyRequirement,
} from "@/modules/foodsafety/requirements";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** The regulatory requirements library (ADR-310). */

export async function createRequirementAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createRequirement(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/requirements/${id}`);
  return state;
}

export async function updateRequirementAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    updateRequirement(ctx, id, formValues(formData)),
  );
}

export async function verifyRequirementAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    verifyRequirement(ctx, id, formValues(formData)),
  );
}

export async function retireRequirementAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    retireRequirement(ctx, id, formValues(formData)),
  );
}

export async function linkRequirementAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  const [entityType, entityId] = (formValues(formData).target ?? "").split(":");
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    linkRequirement(ctx, id, { entityType, entityId }),
  );
}

export async function unlinkRequirementAction(
  orgSlug: string,
  id: string,
  linkId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => unlinkRequirement(ctx, id, linkId));
}

/** Label checks of a labelling requirement (ADR-311). */
export async function addLabelRuleAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addLabelRule(ctx, id, formValues(formData));
  });
}

export async function removeLabelRuleAction(
  orgSlug: string,
  ruleId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => removeLabelRule(ctx, ruleId));
}
