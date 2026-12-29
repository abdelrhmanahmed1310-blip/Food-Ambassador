"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  closeComplianceAction,
  createComplianceAction,
} from "@/modules/foodsafety/regulatory-center";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** The compliance action plan of the Regulatory Intelligence Center (ADR-317). */

export async function createComplianceActionAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createComplianceAction(ctx, formValues(formData));
    return { message: (await getTranslations("regulatory"))("actionAdded") };
  });
}

export async function closeComplianceActionAction(
  orgSlug: string,
  actionId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await closeComplianceAction(ctx, actionId, formValues(formData));
    return { message: (await getTranslations("regulatory"))("actionClosed") };
  });
}
