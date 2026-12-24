"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/components/forms/action-state";
import {
  cancelScar,
  closeScar,
  raiseScar,
  recordScarResponse,
  sendBackScar,
} from "@/modules/foodsafety/scar";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Supplier corrective action requests (ADR-308). */

export async function raiseScarAction(orgSlug: string, previous: ActionState, formData: FormData) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await raiseScar(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/suppliers/corrective-requests/${id}`);
  return state;
}

export async function scarResponseAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    recordScarResponse(ctx, id, formValues(formData)),
  );
}

export async function scarSendBackAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    sendBackScar(ctx, id, formValues(formData)),
  );
}

export async function scarCloseAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    closeScar(ctx, id, formValues(formData)),
  );
}

export async function scarCancelAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    cancelScar(ctx, id, formValues(formData)),
  );
}
