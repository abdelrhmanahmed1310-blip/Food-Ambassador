"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";

type Option = { value: string; label: string };
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const TYPES = ["PRODUCT", "SURFACE_SWAB", "HAND_SWAB", "WATER", "ICE", "AIR", "OTHER"] as const;

/** Plan a laboratory sample (ADR-309). */
export function LabSampleForm({
  action,
  branches,
  products,
  today,
}: {
  action: Action;
  branches: Option[];
  products: Option[];
  today: string;
}) {
  const t = useTranslations("lab");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("plan")} pendingLabel={tc("saving")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField
          name="branchId"
          label={t("branch")}
          options={branches}
          placeholder={tc("select")}
          required
        />
        <SelectField
          name="sampleType"
          label={t("sampleType")}
          options={TYPES.map((v) => ({ value: v, label: t(`types.${v}`) }))}
          placeholder={tc("select")}
          required
        />
        <TextField
          name="plannedOn"
          type="date"
          label={t("plannedOn")}
          defaultValue={today}
          required
        />
        <div className="sm:col-span-2">
          <TextField
            name="description"
            label={t("description")}
            hint={t("descriptionHint")}
            required
          />
        </div>
        <TextField name="laboratory" label={t("laboratory")} required />
        {products.length ? (
          <SelectField
            name="productId"
            label={t("product")}
            options={products}
            placeholder="—"
            optionalLabel={tc("optional")}
          />
        ) : null}
        <TextField name="lotCode" label={t("lotCode")} optionalLabel={tc("optional")} dir="ltr" />
      </div>
    </ActionForm>
  );
}

export function LabSentForm({ action, today }: { action: Action; today: string }) {
  const t = useTranslations("lab");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("markSent")} pendingLabel={tc("saving")}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="sentOn" type="date" label={t("sentOn")} defaultValue={today} required />
        <TextField
          name="labReference"
          label={t("labReference")}
          optionalLabel={tc("optional")}
          dir="ltr"
        />
      </div>
    </ActionForm>
  );
}

const ROWS = 6;

/** The laboratory's results, one row each, as printed (ADR-309); empty rows are left out. */
const NUTRIENT_KEYS = [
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

export function LabResultsForm({ action }: { action: Action }) {
  const t = useTranslations("lab");
  const tn = useTranslations("nutrition.nutrients");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={t("saveResults")} pendingLabel={tc("saving")}>
      <div className="space-y-3">
        {Array.from({ length: ROWS }, (_, i) => (
          <fieldset
            key={i}
            className="border-border grid gap-2 rounded-lg border p-3 sm:grid-cols-8"
            data-row={i}
          >
            <legend className="sr-only">{t("resultRow", { n: i + 1 })}</legend>
            <input
              name={`results.${i}.parameter`}
              placeholder={t("parameter")}
              aria-label={t("parameterN", { n: i + 1 })}
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm sm:col-span-2"
            />
            <input
              name={`results.${i}.resultText`}
              placeholder={t("resultText")}
              aria-label={t("resultTextN", { n: i + 1 })}
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm"
            />
            <input
              name={`results.${i}.value`}
              placeholder={t("value")}
              aria-label={t("valueN", { n: i + 1 })}
              inputMode="decimal"
              dir="ltr"
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm"
            />
            <input
              name={`results.${i}.unit`}
              placeholder={t("unit")}
              aria-label={t("unitN", { n: i + 1 })}
              dir="ltr"
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm"
            />
            <div className="flex gap-1">
              <input
                name={`results.${i}.specMin`}
                placeholder={t("min")}
                aria-label={t("minN", { n: i + 1 })}
                inputMode="decimal"
                dir="ltr"
                className="border-border bg-surface w-full rounded-md border px-2 py-1 text-sm"
              />
              <input
                name={`results.${i}.specMax`}
                placeholder={t("max")}
                aria-label={t("maxN", { n: i + 1 })}
                inputMode="decimal"
                dir="ltr"
                className="border-border bg-surface w-full rounded-md border px-2 py-1 text-sm"
              />
            </div>
            <select
              name={`results.${i}.nutrient`}
              aria-label={t("nutrientN", { n: i + 1 })}
              defaultValue=""
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm"
            >
              <option value="">{t("notNutrient")}</option>
              {NUTRIENT_KEYS.map((n) => (
                <option key={n} value={n}>
                  {tn(n)}
                </option>
              ))}
            </select>
            <select
              name={`results.${i}.labOutcome`}
              aria-label={t("labOutcomeN", { n: i + 1 })}
              defaultValue="NOT_STATED"
              className="border-border bg-surface rounded-md border px-2 py-1 text-sm"
            >
              {(["NOT_STATED", "PASS", "FAIL"] as const).map((o) => (
                <option key={o} value={o}>
                  {t(`labOutcomes.${o}`)}
                </option>
              ))}
            </select>
          </fieldset>
        ))}
      </div>
    </ActionForm>
  );
}

/** Use this sample's nutrient results as its product's nutrition values (ADR-312). */
export function LabNutritionForm({ action }: { action: Action }) {
  const t = useTranslations("lab");
  const tn = useTranslations("nutrition.bases");
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={t("useForNutrition")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <div className="max-w-xs">
        <SelectField
          name="basis"
          label={t("nutritionBasis")}
          options={(["PER_100G", "PER_100ML"] as const).map((b) => ({ value: b, label: tn(b) }))}
          defaultValue="PER_100G"
          required
        />
      </div>
    </ActionForm>
  );
}
