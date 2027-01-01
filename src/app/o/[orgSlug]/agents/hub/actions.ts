"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/components/forms/action-state";
import { askHub } from "@/modules/agents/hub";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Intelligence Hub (ADR-325). */
export async function askHubAction(orgSlug: string, previous: ActionState, formData: FormData) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await askHub(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/agents/hub/${id}`);
  return state;
}
