"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";

type Option = { value: string; label: string };
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

/** Ask Claude for a first draft of an SOP (ADR-304). */
export function AiSopDraftForm({ action, branches }: { action: Action; branches: Option[] }) {
  const t = useTranslations("aiDrafts");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("draftSop")} pendingLabel={t("drafting")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="code" label={t("code")} hint={t("codeHint")} dir="ltr" required />
        <SelectField
          name="type"
          label={t("type")}
          options={["SOP", "WORK_INSTRUCTION", "POLICY"].map((v) => ({
            value: v,
            label: t(`types.${v}`),
          }))}
          defaultValue="SOP"
        />
        <SelectField
          name="branchId"
          label={t("branch")}
          options={branches}
          placeholder={t("allBranches")}
          optionalLabel={tc("optional")}
        />
        <div className="sm:col-span-3">
          <TextField name="topic" label={t("topic")} hint={t("topicHint")} required />
        </div>
      </div>
    </ActionForm>
  );
}

/** Ask Claude for a HACCP plan outline (ADR-304). */
export function AiHaccpDraftForm({ action, branches }: { action: Action; branches: Option[] }) {
  const t = useTranslations("aiDrafts");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("draftHaccp")} pendingLabel={t("drafting")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="code" label={t("code")} hint={t("codeHint")} dir="ltr" required />
        <TextField name="name" label={t("planName")} required />
        <SelectField
          name="branchId"
          label={t("branch")}
          options={branches}
          placeholder={t("allBranches")}
          optionalLabel={tc("optional")}
        />
        <div className="sm:col-span-3">
          <TextField name="description" label={t("process")} hint={t("processHint")} required />
        </div>
      </div>
    </ActionForm>
  );
}
