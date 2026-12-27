"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import {
  ActionForm,
  CheckboxField,
  CheckboxGroup,
  SelectField,
  TextField,
} from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const INDUSTRIES = [
  "RESTAURANT_CAFE",
  "CLOUD_KITCHEN",
  "HOTEL_CATERING",
  "MANUFACTURER",
  "IMPORTER_EXPORTER",
  "DISTRIBUTOR",
  "RETAILER",
  "SUPPLIER",
  "STARTUP",
  "CONSULTANT",
] as const;
const COUNTRIES = ["SA", "EG", "AE", "KW", "QA", "BH", "OM", "JO"] as const;
const EMPLOYEES = ["1_10", "11_50", "51_200", "201_1000", "1000_PLUS"] as const;
const REVENUE = ["UNDER_1M", "1M_5M", "5M_20M", "20M_100M", "OVER_100M"] as const;
const GROUPS = {
  productCategories: [
    "BAKERY",
    "DAIRY",
    "MEAT_POULTRY",
    "SEAFOOD",
    "PRODUCE",
    "BEVERAGES",
    "READY_MEALS",
    "DRY_GOODS",
    "FROZEN",
    "CONFECTIONERY",
  ],
  operatingModels: [
    "DINE_IN",
    "TAKEAWAY",
    "DELIVERY",
    "CATERING",
    "RETAIL",
    "WHOLESALE",
    "MANUFACTURING",
    "IMPORT",
    "EXPORT",
  ],
  existingSystems: ["POS", "ERP", "ACCOUNTING", "INVENTORY", "SPREADSHEETS", "PAPER"],
  challenges: [
    "FOOD_COST",
    "WASTE",
    "STOCK_OUTS",
    "FOOD_SAFETY",
    "COMPLIANCE",
    "SUPPLIER_QUALITY",
    "STAFF_TRAINING",
    "LABOUR_COST",
    "GROWTH",
    "ENERGY",
  ],
  certifications: ["HACCP", "ISO_22000", "FSSC_22000", "BRCGS", "HALAL", "GMP"],
  priorities: [
    "PROFITABILITY",
    "FOOD_SAFETY",
    "COMPLIANCE",
    "EFFICIENCY",
    "GROWTH",
    "SUSTAINABILITY",
  ],
} as const;

export interface ProfileDefaults {
  industry?: string;
  countries?: string[];
  employeesBand?: string | null;
  locations?: number | null;
  revenueBand?: string | null;
  productCategories?: string[];
  operatingModels?: string[];
  existingSystems?: string[];
  challenges?: string[];
  certifications?: string[];
  priorities?: string[];
}

/** The business profile (ADR-315): two required answers, the rest optional. */
export function BusinessProfileForm({
  action,
  defaults = {},
  currency,
}: {
  action: Action;
  defaults?: ProfileDefaults;
  currency: string;
}) {
  const t = useTranslations("businessProfile");
  const tc = useTranslations("common");
  const known = new Set<string>(COUNTRIES);
  const other = (defaults.countries ?? []).filter((c) => !known.has(c)).join(", ");
  return (
    <ActionForm action={action} submitLabel={t("save")} pendingLabel={tc("saving")}>
      <div className="space-y-6">
        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold">{t("required")}</legend>
          <SelectField
            name="industry"
            label={t("industry")}
            options={INDUSTRIES.map((v) => ({ value: v, label: t(`industries.${v}`) }))}
            defaultValue={defaults.industry}
            placeholder={tc("select")}
            required
          />
          <CheckboxGroup
            name="countries"
            legend={t("countries")}
            options={COUNTRIES.map((v) => ({ value: v, label: t(`countryNames.${v}`) }))}
            defaultValues={defaults.countries ?? []}
          />
          <TextField
            name="otherCountries"
            label={t("otherCountries")}
            hint={t("otherCountriesHint")}
            defaultValue={other}
            optionalLabel={tc("optional")}
            dir="ltr"
          />
        </fieldset>
        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold">{t("optionalSection")}</legend>
          <p className="text-muted text-xs">{t("optionalHint")}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <SelectField
              name="employeesBand"
              label={t("employees")}
              options={EMPLOYEES.map((v) => ({ value: v, label: t(`employeeBands.${v}`) }))}
              defaultValue={defaults.employeesBand ?? ""}
              placeholder={tc("select")}
              optionalLabel={tc("optional")}
            />
            <TextField
              name="locations"
              label={t("locations")}
              inputMode="numeric"
              defaultValue={defaults.locations ? String(defaults.locations) : ""}
              optionalLabel={tc("optional")}
              dir="ltr"
            />
            <SelectField
              name="revenueBand"
              label={t("revenue", { currency })}
              options={REVENUE.map((v) => ({ value: v, label: t(`revenueBands.${v}`) }))}
              defaultValue={defaults.revenueBand ?? ""}
              placeholder={tc("select")}
              optionalLabel={tc("optional")}
            />
          </div>
          {(Object.keys(GROUPS) as Array<keyof typeof GROUPS>).map((g) => (
            <CheckboxGroup
              key={g}
              name={g}
              legend={t(`groups.${g}`)}
              options={GROUPS[g].map((v) => ({ value: v, label: t(`options.${g}.${v}`) }))}
              defaultValues={defaults[g] ?? []}
            />
          ))}
        </fieldset>
      </div>
    </ActionForm>
  );
}

export function ApplyModulesForm({ action }: { action: Action }) {
  const t = useTranslations("businessProfile");
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={t("applyModules")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <CheckboxField name="hideOthers" label={t("hideOthers")} />
      <p className="text-muted mt-1 text-xs">{t("hideOthersHint")}</p>
    </ActionForm>
  );
}
