"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { initialActionState, type ActionState } from "@/components/forms/action-state";
import { SubmitButton } from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/** A certificate, licence or lab report from a photo or PDF (ADR-305); on a phone, the camera. */
export function IntakeForm({ action }: { action: Action }) {
  const t = useTranslations("intake");
  const [state, formAction] = useActionState(action, initialActionState);
  const error = state.fieldErrors?.file ?? state.formError;
  return (
    <form action={formAction} className="space-y-3" key={state.seq ?? 0}>
      <div>
        <label htmlFor="intake-file" className="mb-1 block text-sm font-medium">
          {t("file")}
        </label>
        <input
          id="intake-file"
          name="file"
          type="file"
          required
          accept="image/jpeg,image/png,image/webp,application/pdf"
          capture="environment"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "intake-file-error" : "intake-file-hint"}
          className="block text-sm"
        />
        {error ? (
          <p id="intake-file-error" role="alert" className="text-danger mt-1 text-xs">
            {error}
          </p>
        ) : (
          <p id="intake-file-hint" className="text-muted mt-1 text-xs">
            {t("fileHint")}
          </p>
        )}
      </div>
      <SubmitButton label={t("read")} pendingLabel={t("reading")} />
    </form>
  );
}
