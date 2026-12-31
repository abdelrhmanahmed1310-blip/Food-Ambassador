"use server";

import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import { addRoleNote, archiveRoleNote, saveRoleSettings } from "@/modules/agents/roles-service";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Agent roles (ADR-324). */

const saved = async () => ({ message: (await getTranslations("common"))("savedSuccessfully") });

export async function saveRoleSettingsAction(
  orgSlug: string,
  roleKey: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await saveRoleSettings(ctx, roleKey, formValues(formData));
    return saved();
  });
}

export async function addRoleNoteAction(
  orgSlug: string,
  roleKey: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addRoleNote(ctx, roleKey, formValues(formData));
    return saved();
  });
}

export async function archiveRoleNoteAction(
  orgSlug: string,
  noteId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => archiveRoleNote(ctx, noteId));
}
