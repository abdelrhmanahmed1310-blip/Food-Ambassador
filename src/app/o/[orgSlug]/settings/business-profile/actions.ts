"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import { applyModuleRecommendation, saveBusinessProfile } from "@/modules/business-profile/service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** The business profile wizard (ADR-315). */

const MULTI = [
  "productCategories",
  "operatingModels",
  "existingSystems",
  "challenges",
  "certifications",
  "priorities",
];

export async function saveProfileAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  const v = formValues(formData);
  const countries = [
    ...formData.getAll("countries").map(String),
    ...(v.otherCountries ?? "").split(/[\s,]+/).filter(Boolean),
  ];
  const input: Record<string, unknown> = { ...v, countries };
  for (const k of MULTI) input[k] = formData.getAll(k).map(String);
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await saveBusinessProfile(ctx, input, true);
    return { message: (await getTranslations("businessProfile"))("saved") };
  });
}

export async function applyModulesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await applyModuleRecommendation(ctx, formValues(formData).hideOthers === "on");
    return {
      message: (await getTranslations("businessProfile"))("applied", {
        on: r.switchedOn.length,
        off: r.switchedOff.length,
      }),
    };
  });
}
