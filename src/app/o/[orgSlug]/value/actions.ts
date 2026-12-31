"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  createInitiative,
  endInitiative,
  startInitiative,
  validateInitiative,
} from "@/modules/value/service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Value Realization Center initiatives (ADR-322). */

const saved = async () => ({ message: (await getTranslations("common"))("savedSuccessfully") });

export async function createInitiativeAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createInitiative(ctx, formValues(formData));
    return saved();
  });
}

export async function startInitiativeAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    startInitiative(ctx, id, formValues(formData)),
  );
}

export async function endInitiativeAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    endInitiative(ctx, id, formValues(formData)),
  );
}

export async function validateInitiativeAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    validateInitiative(ctx, id, formValues(formData)),
  );
}
