"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  archiveInvestment,
  archiveScenario,
  createInvestment,
  createScenario,
} from "@/modules/finance/profitability";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Profit planner and investment cases (ADR-321). */

const saved = async () => ({ message: (await getTranslations("common"))("savedSuccessfully") });

export async function createScenarioAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createScenario(ctx, {
      ...formValues(formData),
      variableGroups: formData.getAll("variableGroups").map(String),
    });
    return saved();
  });
}

export async function archiveScenarioAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => archiveScenario(ctx, id));
}

export async function createInvestmentAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createInvestment(ctx, formValues(formData));
    return saved();
  });
}

export async function archiveInvestmentAction(
  orgSlug: string,
  id: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => archiveInvestment(ctx, id));
}
