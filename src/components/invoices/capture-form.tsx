"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { initialActionState, type ActionState } from "@/components/forms/action-state";
import { SubmitButton } from "@/components/forms/fields";

type Option = { value: string; label: string };
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const selectClass = "border-border bg-surface w-full rounded-md border px-3 py-2 text-sm";

/**
 * Read a supplier invoice from a photo or PDF (ADR-273). On a phone the file
 * picker offers the camera. The supplier may be left to be recognised.
 */
export function InvoiceCaptureForm({
  action,
  suppliers,
  companies,
}: {
  action: Action;
  suppliers: Option[];
  companies: Option[];
}) {
  const t = useTranslations();
  const [state, formAction] = useActionState(action, initialActionState);
  const fileError = state.fieldErrors?.file;
  const supplierError = state.fieldErrors?.supplierId;
  return (
    <form action={formAction} className="space-y-4" key={state.seq ?? 0}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="capture-file" className="mb-1 block text-sm font-medium">
            {t("invoiceCapture.file")}
          </label>
          <input
            id="capture-file"
            name="file"
            type="file"
            required
            accept="image/jpeg,image/png,image/webp,application/pdf"
            capture="environment"
            aria-invalid={fileError ? true : undefined}
            aria-describedby={fileError ? "capture-file-error" : "capture-file-hint"}
            className="block text-sm"
          />
          {fileError ? (
            <p id="capture-file-error" role="alert" className="text-danger mt-1 text-xs">
              {fileError}
            </p>
          ) : (
            <p id="capture-file-hint" className="text-muted mt-1 text-xs">
              {t("invoiceCapture.fileHint")}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="capture-supplier" className="mb-1 block text-sm font-medium">
            {t("invoiceCapture.supplier")}
          </label>
          <select
            id="capture-supplier"
            name="supplierId"
            defaultValue={state.values?.supplierId ?? ""}
            aria-invalid={supplierError ? true : undefined}
            aria-describedby={supplierError ? "capture-supplier-error" : undefined}
            className={selectClass}
          >
            <option value="">{t("invoiceCapture.recognise")}</option>
            {suppliers.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          {supplierError ? (
            <p id="capture-supplier-error" role="alert" className="text-danger mt-1 text-xs">
              {supplierError}
            </p>
          ) : null}
        </div>
        {companies.length > 1 ? (
          <div>
            <label htmlFor="capture-company" className="mb-1 block text-sm font-medium">
              {t("invoices.company")}
            </label>
            <select
              id="capture-company"
              name="companyId"
              defaultValue={state.values?.companyId ?? companies[0].value}
              className={selectClass}
            >
              {companies.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      <SubmitButton label={t("invoiceCapture.read")} pendingLabel={t("invoiceCapture.reading")} />
      {state.formError && !fileError && !supplierError ? (
        <p role="alert" className="text-danger text-sm">
          {state.formError}
        </p>
      ) : null}
    </form>
  );
}
