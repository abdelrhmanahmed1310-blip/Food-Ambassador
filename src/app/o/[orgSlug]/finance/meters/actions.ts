"use server";

import type { ActionState } from "@/components/forms/action-state";
import { deleteMeterReading, recordMeterReading } from "@/modules/finance/meters";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Record a utility meter reading (ADR-268). */
export async function recordMeterReadingAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await recordMeterReading(ctx, formValues(formData));
  });
}

/** Delete a wrong reading, to enter it again (ADR-268). */
export async function deleteMeterReadingAction(
  orgSlug: string,
  readingId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => deleteMeterReading(ctx, readingId));
}
