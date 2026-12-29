"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import { recordHealthSnapshot, saveHealthIndexSettings } from "@/modules/health-index/service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Health Index weights and food cost target (ADR-315). */
export async function saveHealthSettingsAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await saveHealthIndexSettings(ctx, {
      ...formValues(formData),
      notApplicable: formData.getAll("notApplicable").map(String),
    });
    return { message: (await getTranslations("common"))("savedSuccessfully") };
  });
}

/** Save today's index to the trend now, rather than waiting for the nightly run. */
export async function recordHealthSnapshotAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await recordHealthSnapshot(ctx);
    return { message: (await getTranslations("common"))("savedSuccessfully") };
  });
}
