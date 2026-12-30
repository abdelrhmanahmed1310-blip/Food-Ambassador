"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const CATEGORIES = [
  "LICENSING",
  "HYGIENE",
  "TEMPERATURE",
  "ALLERGENS",
  "LABELLING",
  "TRACEABILITY",
  "PERSONNEL",
  "PREMISES",
  "WATER",
  "PEST_CONTROL",
  "WASTE",
  "OTHER",
] as const;

type Defaults = Partial<
  Record<
    | "code"
    | "jurisdiction"
    | "authority"
    | "category"
    | "title"
    | "requirementText"
    | "sourceTitle"
    | "sourceReference"
    | "sourceUrl"
    | "sourceIssuedOn"
    | "effectiveOn"
    | "limitations",
    string
  >
>;

/** A requirement as its source states it (ADR-310). */
export function RequirementForm({
  action,
  defaults = {},
  submitLabel,
  editing = false,
}: {
  action: Action;
  defaults?: Defaults;
  submitLabel: string;
  editing?: boolean;
}) {
  const t = useTranslations("requirements");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={submitLabel} pendingLabel={tc("saving")}>
      {editing ? <input type="hidden" name="code" value={defaults.code} /> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        {editing ? null : (
          <TextField
            name="code"
            label={t("code")}
            defaultValue={defaults.code}
            dir="ltr"
            required
          />
        )}
        <TextField
          name="jurisdiction"
          label={t("jurisdiction")}
          hint={t("jurisdictionHint")}
          defaultValue={defaults.jurisdiction}
          dir="ltr"
          required
        />
        <TextField
          name="authority"
          label={t("authority")}
          defaultValue={defaults.authority}
          required
        />
        <SelectField
          name="category"
          label={t("category")}
          options={CATEGORIES.map((v) => ({ value: v, label: t(`categories.${v}`) }))}
          defaultValue={defaults.category}
          placeholder={tc("select")}
          required
        />
        <div className="sm:col-span-2">
          <TextField name="title" label={t("title")} defaultValue={defaults.title} required />
        </div>
        <div className="sm:col-span-3">
          <TextField
            name="requirementText"
            label={t("requirementText")}
            hint={t("requirementTextHint")}
            defaultValue={defaults.requirementText}
            required
          />
        </div>
        <TextField
          name="sourceTitle"
          label={t("sourceTitle")}
          defaultValue={defaults.sourceTitle}
          required
        />
        <TextField
          name="sourceReference"
          label={t("sourceReference")}
          hint={t("sourceReferenceHint")}
          defaultValue={defaults.sourceReference}
          required
        />
        <TextField
          name="sourceIssuedOn"
          type="date"
          label={t("sourceIssuedOn")}
          defaultValue={defaults.sourceIssuedOn}
          optionalLabel={tc("optional")}
        />
        <TextField
          name="effectiveOn"
          type="date"
          label={t("effectiveOn")}
          defaultValue={defaults.effectiveOn}
          optionalLabel={tc("optional")}
        />
        <div className="sm:col-span-3">
          <TextField
            name="sourceUrl"
            label={t("sourceUrl")}
            defaultValue={defaults.sourceUrl}
            optionalLabel={tc("optional")}
            dir="ltr"
          />
        </div>
        <div className="sm:col-span-3">
          <TextField
            name="limitations"
            label={t("limitations")}
            hint={t("limitationsHint")}
            defaultValue={defaults.limitations}
            optionalLabel={tc("optional")}
          />
        </div>
      </div>
      {editing ? <p className="text-muted mt-2 text-xs">{t("editHint")}</p> : null}
    </ActionForm>
  );
}

export function VerifyRequirementForm({
  action,
  dueDefault,
}: {
  action: Action;
  dueDefault: string;
}) {
  const t = useTranslations("requirements");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("verify")} pendingLabel={tc("saving")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <TextField
            name="note"
            label={t("verificationNote")}
            hint={t("verificationNoteHint")}
            required
          />
        </div>
        <TextField
          name="reviewDueOn"
          type="date"
          label={t("reviewDueOn")}
          defaultValue={dueDefault}
          required
        />
      </div>
    </ActionForm>
  );
}

export function LinkRequirementForm({
  action,
  options,
}: {
  action: Action;
  options: Array<{ value: string; label: string; type: string }>;
}) {
  const t = useTranslations("requirements");
  const tc = useTranslations("common");
  const types = ["FS_DOCUMENT", "HACCP_PLAN", "CHECKLIST_TEMPLATE", "AUDIT_TEMPLATE"] as const;
  return (
    <ActionForm
      action={action}
      submitLabel={t("link")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <label className="block text-sm">
        <span className="mb-1 block font-medium">{t("control")}</span>
        <select
          name="target"
          required
          className="border-border bg-surface w-full rounded-md border px-3 py-2"
        >
          <option value="">{tc("select")}</option>
          {types.map((type) => {
            const list = options.filter((o) => o.type === type);
            return list.length ? (
              <optgroup key={type} label={t(`linkTypes.${type}`)}>
                {list.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>
    </ActionForm>
  );
}

const NUTRIENTS = [
  "energyKcal",
  "energyKj",
  "fat",
  "saturatedFat",
  "carbohydrate",
  "sugars",
  "fibre",
  "protein",
  "salt",
  "sodium",
] as const;
const RULE_KINDS = [
  "ARABIC_NAME",
  "ARABIC_INGREDIENTS",
  "INGREDIENT_LIST",
  "NUTRIENT_DECLARED",
  "PER_100_DECLARED",
  "PER_PORTION_DECLARED",
] as const;

/** Add a check of generated labels to a labelling requirement (ADR-311). */
export function LabelRuleForm({ action }: { action: Action }) {
  const t = useTranslations("labelChecks");
  const tn = useTranslations("nutrition.nutrients");
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={t("add")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          name="kind"
          label={t("kind")}
          options={RULE_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
          placeholder={tc("select")}
          required
        />
        <SelectField
          name="nutrient"
          label={t("nutrient")}
          hint={t("nutrientHint")}
          options={NUTRIENTS.map((n) => ({ value: n, label: tn(n) }))}
          placeholder={tc("select")}
        />
      </div>
    </ActionForm>
  );
}
