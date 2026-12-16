"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { initialActionState, type ActionState } from "@/components/forms/action-state";
import { SubmitButton } from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * Fill a count from a photo of its filled sheet (ADR-276): what was filled
 * in, and the rows read that could not be matched, for the person to enter.
 */
export function CountPhotoForm({ action }: { action: Action }) {
  const t = useTranslations();
  const [state, formAction] = useActionState(action, initialActionState);
  const fileError = state.fieldErrors?.file;
  const notMatched: Array<{ text: string; quantity: string; reason: string }> = state.data
    ?.notMatched
    ? JSON.parse(state.data.notMatched)
    : [];
  return (
    <div className="space-y-3">
      <form action={formAction} className="flex flex-wrap items-end gap-3" key={state.seq ?? 0}>
        <div>
          <label htmlFor="count-photo" className="mb-1 block text-sm font-medium">
            {t("countFill.photo")}
          </label>
          <input
            id="count-photo"
            name="file"
            type="file"
            required
            accept="image/jpeg,image/png,image/webp,application/pdf"
            capture="environment"
            aria-invalid={fileError ? true : undefined}
            aria-describedby={fileError ? "count-photo-error" : "count-photo-hint"}
            className="block text-sm"
          />
          {fileError ? (
            <p id="count-photo-error" role="alert" className="text-danger mt-1 text-xs">
              {fileError}
            </p>
          ) : (
            <p id="count-photo-hint" className="text-muted mt-1 text-xs">
              {t("invoiceCapture.fileHint")}
            </p>
          )}
        </div>
        <SubmitButton label={t("countFill.read")} pendingLabel={t("invoiceCapture.reading")} />
      </form>
      {state.formError && !fileError ? (
        <p role="alert" className="text-danger text-sm">
          {state.formError}
        </p>
      ) : null}
      {state.ok && state.message ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success rounded-md border px-3 py-2 text-sm"
        >
          {state.message}
        </p>
      ) : null}
      {notMatched.length > 0 ? (
        <div className="border-border space-y-2 rounded-md border p-3">
          <h3 className="text-sm font-semibold">{t("countFill.notMatched")}</h3>
          <ul className="space-y-1 text-sm" data-testid="count-photo-not-matched">
            {notMatched.map((m, i) => (
              <li key={i}>
                <bdi>{m.text}</bdi> — <span className="ltr-value">{m.quantity}</span>
                <span className="text-muted block text-xs">{m.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
