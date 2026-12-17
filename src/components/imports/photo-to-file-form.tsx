"use client";

import { useActionState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { initialActionState, type ActionState } from "@/components/forms/action-state";
import { SubmitButton } from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * Read a photo into an upload file (ADR-281, ADR-282): the workbook that comes
 * back downloads at once, to be checked and uploaded with the import form.
 */
export function PhotoToFileForm({
  action,
  id,
  title,
  hint,
  branches,
}: {
  action: Action;
  id: string;
  title: string;
  hint: string;
  /** The branch the log is from, when the file needs one. */
  branches?: Array<{ value: string; label: string }>;
}) {
  const t = useTranslations();
  const [state, formAction] = useActionState(action, initialActionState);
  const link = useRef<HTMLAnchorElement>(null);
  const fileError = state.fieldErrors?.file;
  const href =
    state.ok && state.data?.file
      ? `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${state.data.file}`
      : null;
  useEffect(() => {
    if (href) link.current?.click();
  }, [href, state.seq]);
  return (
    <section
      id={id}
      className="border-border bg-surface scroll-mt-20 space-y-3 rounded-lg border p-4 sm:p-6"
    >
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="text-muted text-sm">{hint}</p>
      <form action={formAction} className="flex flex-wrap items-end gap-3" key={state.seq ?? 0}>
        {branches ? (
          <div>
            <label htmlFor={`${id}-branch`} className="mb-1 block text-sm font-medium">
              {t("import.photoBranch")}
            </label>
            <select
              id={`${id}-branch`}
              name="branchId"
              required
              defaultValue={state.values?.branchId ?? branches[0]?.value ?? ""}
              className="border-border bg-surface rounded-md border px-3 py-2 text-sm"
            >
              {branches.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <label htmlFor={`${id}-file`} className="mb-1 block text-sm font-medium">
            {t("import.photo")}
          </label>
          <input
            id={`${id}-file`}
            name="file"
            type="file"
            required
            accept="image/jpeg,image/png,image/webp,application/pdf"
            capture="environment"
            aria-invalid={fileError ? true : undefined}
            className="block text-sm"
          />
          {fileError ? (
            <p role="alert" className="text-danger mt-1 text-xs">
              {fileError}
            </p>
          ) : null}
        </div>
        <SubmitButton label={t("import.readPhoto")} pendingLabel={t("invoiceCapture.reading")} />
      </form>
      {state.formError && !fileError ? (
        <p role="alert" className="text-danger text-sm">
          {state.formError}
        </p>
      ) : null}
      {href ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success rounded-md border px-3 py-2 text-sm"
        >
          {state.message}{" "}
          <a
            ref={link}
            href={href}
            download={state.data?.fileName ?? "from-photo.xlsx"}
            className="font-medium underline"
          >
            {t("import.downloadAgain")}
          </a>
        </p>
      ) : null}
    </section>
  );
}
