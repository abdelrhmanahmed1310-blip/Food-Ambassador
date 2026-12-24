"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";

type Option = { value: string; label: string };
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const SOURCES = ["RECEIVING", "NON_CONFORMANCE", "COMPLAINT", "AUDIT", "OTHER"] as const;

/** Raise a corrective action request to a supplier (ADR-308). */
export function ScarRaiseForm({
  action,
  suppliers,
  defaults = {},
  dueDefault,
}: {
  action: Action;
  /** Empty when the supplier is fixed by the page. */
  suppliers: Option[];
  defaults?: { supplierId?: string; source?: string; nonConformanceId?: string; auditId?: string };
  dueDefault: string;
}) {
  const t = useTranslations("scar");
  return (
    <ActionForm action={action} submitLabel={t("raise")} pendingLabel={t("raising")}>
      {defaults.nonConformanceId ? (
        <input type="hidden" name="nonConformanceId" value={defaults.nonConformanceId} />
      ) : null}
      {defaults.auditId ? <input type="hidden" name="auditId" value={defaults.auditId} /> : null}
      {suppliers.length === 0 && defaults.supplierId ? (
        <input type="hidden" name="supplierId" value={defaults.supplierId} />
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        {suppliers.length ? (
          <SelectField
            name="supplierId"
            label={t("supplier")}
            options={suppliers}
            placeholder={t("choose")}
            defaultValue={defaults.supplierId}
            required
          />
        ) : null}
        <SelectField
          name="source"
          label={t("source")}
          options={SOURCES.map((v) => ({ value: v, label: t(`sources.${v}`) }))}
          defaultValue={defaults.source ?? "RECEIVING"}
          required
        />
        <TextField
          name="responseDueOn"
          type="date"
          label={t("dueOn")}
          defaultValue={dueDefault}
          required
        />
        <div className="sm:col-span-3">
          <TextField name="title" label={t("title")} required />
        </div>
        <div className="sm:col-span-3">
          <TextField
            name="description"
            label={t("description")}
            hint={t("descriptionHint")}
            required
          />
        </div>
      </div>
    </ActionForm>
  );
}

/** The supplier's answer, as they sent it (ADR-308). */
export function ScarResponseForm({ action }: { action: Action }) {
  const t = useTranslations("scar");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("recordResponse")} pendingLabel={tc("saving")}>
      <div className="grid gap-4">
        <TextField name="rootCause" label={t("rootCause")} required />
        <TextField name="correctiveAction" label={t("correctiveAction")} required />
        <TextField
          name="preventiveAction"
          label={t("preventiveAction")}
          optionalLabel={tc("optional")}
        />
      </div>
    </ActionForm>
  );
}

/** Back to the supplier with the reason and a new date (ADR-308). */
export function ScarSendBackForm({ action, dueDefault }: { action: Action; dueDefault: string }) {
  const t = useTranslations("scar");
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={t("sendBack")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <TextField name="reason" label={t("sendBackReason")} required />
        </div>
        <TextField
          name="responseDueOn"
          type="date"
          label={t("newDueOn")}
          defaultValue={dueDefault}
          required
        />
      </div>
    </ActionForm>
  );
}

export function ScarNoteForm({
  action,
  label,
  submitLabel,
  variant = "primary",
}: {
  action: Action;
  label: string;
  submitLabel: string;
  variant?: "primary" | "secondary" | "danger";
}) {
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={submitLabel}
      pendingLabel={tc("saving")}
      submitVariant={variant}
    >
      <TextField name="note" label={label} required />
    </ActionForm>
  );
}
