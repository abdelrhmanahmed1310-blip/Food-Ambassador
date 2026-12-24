"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";

type Option = { value: string; label: string };
type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

const AUDIT_TYPES = ["INTERNAL", "EXTERNAL", "AUTHORITY", "CUSTOMER"] as const;
const SEVERITIES = ["OBSERVATION", "MINOR", "MAJOR", "CRITICAL"] as const;
const CHANNELS = [
  "IN_PERSON",
  "PHONE",
  "EMAIL",
  "ONLINE",
  "DELIVERY_PLATFORM",
  "SOCIAL_MEDIA",
  "OTHER",
] as const;
const CATEGORIES = [
  "FOREIGN_OBJECT",
  "ILLNESS",
  "ALLERGEN",
  "QUALITY",
  "TEMPERATURE",
  "HYGIENE",
  "SERVICE",
  "OTHER",
] as const;

/** Plan an audit or inspection (ADR-098). */
export function PlanAuditForm({
  action,
  branches,
  today,
  templates = [],
  suppliers = [],
}: {
  action: Action;
  branches: Option[];
  today: string;
  /** Audit templates to score against (ADR-307). */
  templates?: Option[];
  /** Suppliers, for a supplier audit (ADR-308). */
  suppliers?: Option[];
}) {
  const t = useTranslations();
  return (
    <ActionForm action={action} submitLabel={t("audits.plan")} pendingLabel={t("common.saving")}>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          name="branchId"
          label={t("audits.branch")}
          options={branches}
          placeholder={t("common.select")}
          required
        />
        <SelectField
          name="type"
          label={t("audits.type")}
          options={AUDIT_TYPES.map((v) => ({ value: v, label: t(`audits.types.${v}`) }))}
          placeholder={t("common.select")}
          required
        />
        <TextField name="auditor" label={t("audits.auditor")} required />
        <TextField
          name="plannedOn"
          type="date"
          label={t("audits.plannedOn")}
          defaultValue={today}
          required
        />
        <div className="sm:col-span-2">
          <TextField name="scope" label={t("audits.scope")} required />
        </div>
        {suppliers.length ? (
          <div className="sm:col-span-2">
            <SelectField
              name="supplierId"
              label={t("scar.auditedSupplier")}
              hint={t("scar.auditedSupplierHint")}
              options={suppliers}
              placeholder={t("scar.notSupplierAudit")}
              optionalLabel={t("common.optional")}
            />
          </div>
        ) : null}
        {templates.length ? (
          <div className="sm:col-span-2">
            <SelectField
              name="templateId"
              label={t("auditTemplates.template")}
              hint={t("auditTemplates.templateHint")}
              options={templates}
              placeholder={t("auditTemplates.noTemplate")}
              optionalLabel={t("common.optional")}
            />
          </div>
        ) : null}
      </div>
    </ActionForm>
  );
}

export function FindingForm({ action }: { action: Action }) {
  const t = useTranslations();
  return (
    <ActionForm
      action={action}
      submitLabel={t("audits.addFinding")}
      pendingLabel={t("common.saving")}
      submitVariant="secondary"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField
          name="severity"
          label={t("audits.severity")}
          options={SEVERITIES.map((v) => ({ value: v, label: t(`audits.severities.${v}`) }))}
          placeholder={t("common.select")}
          required
        />
        <TextField
          name="reference"
          label={t("audits.reference")}
          optionalLabel={t("common.optional")}
        />
        <TextField name="description" label={t("audits.finding")} required />
      </div>
      <p className="text-muted text-xs">{t("audits.findingHint")}</p>
    </ActionForm>
  );
}

export function CompleteAuditForm({ action, today }: { action: Action; today: string }) {
  const t = useTranslations();
  return (
    <ActionForm
      action={action}
      submitLabel={t("audits.complete")}
      pendingLabel={t("common.saving")}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField
          name="conductedOn"
          type="date"
          label={t("audits.conductedOn")}
          defaultValue={today}
          required
        />
        <TextField
          name="result"
          label={t("audits.result")}
          hint={t("audits.resultHint")}
          optionalLabel={t("common.optional")}
        />
        <TextField
          name="summary"
          label={t("audits.summary")}
          optionalLabel={t("common.optional")}
        />
      </div>
    </ActionForm>
  );
}

/** Log a customer complaint. Foreign objects, illness and allergens open a non-conformance. */
export function ComplaintForm({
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
  const t = useTranslations();
  return (
    <ActionForm action={action} submitLabel={t("complaints.log")} pendingLabel={t("common.saving")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField
          name="branchId"
          label={t("complaints.branch")}
          options={branches}
          defaultValue={branches.length === 1 ? branches[0].value : undefined}
          placeholder={t("common.select")}
          required
        />
        <TextField
          name="receivedOn"
          type="date"
          label={t("complaints.receivedOn")}
          defaultValue={today}
          required
        />
        <SelectField
          name="channel"
          label={t("complaints.channel")}
          options={CHANNELS.map((v) => ({ value: v, label: t(`complaints.channels.${v}`) }))}
          placeholder={t("common.select")}
          required
        />
        <SelectField
          name="category"
          label={t("complaints.category")}
          options={CATEGORIES.map((v) => ({ value: v, label: t(`complaints.categories.${v}`) }))}
          placeholder={t("common.select")}
          required
        />
        <SelectField
          name="productId"
          label={t("complaints.product")}
          options={products}
          placeholder="—"
        />
        <TextField
          name="lotCode"
          label={t("complaints.lot")}
          optionalLabel={t("common.optional")}
          dir="ltr"
        />
        <TextField
          name="orderReference"
          label={t("complaints.orderReference")}
          optionalLabel={t("common.optional")}
          dir="ltr"
        />
        <TextField
          name="customerName"
          label={t("complaints.customerName")}
          optionalLabel={t("common.optional")}
        />
        <TextField
          name="customerContact"
          label={t("complaints.customerContact")}
          optionalLabel={t("common.optional")}
          dir="ltr"
        />
        <div className="sm:col-span-3">
          <TextField name="description" label={t("complaints.description")} required />
        </div>
      </div>
      <p className="text-muted text-xs">{t("complaints.safetyHint")}</p>
    </ActionForm>
  );
}

export function TextActionForm({
  action,
  name,
  label,
  submitLabel,
  extra,
}: {
  action: Action;
  name: string;
  label: string;
  submitLabel: string;
  extra?: { name: string; label: string };
}) {
  const t = useTranslations();
  return (
    <ActionForm
      action={action}
      submitLabel={submitLabel}
      pendingLabel={t("common.saving")}
      submitVariant="secondary"
    >
      <TextField name={name} label={label} required />
      {extra ? (
        <TextField name={extra.name} label={extra.label} optionalLabel={t("common.optional")} />
      ) : null}
    </ActionForm>
  );
}

/** A new audit template (ADR-307). */
export function AuditTemplateForm({ action }: { action: Action }) {
  const t = useTranslations();
  return (
    <ActionForm action={action} submitLabel={t("common.create")} pendingLabel={t("common.saving")}>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="code" label={t("auditTemplates.code")} dir="ltr" required />
        <TextField name="name" label={t("auditTemplates.name")} required />
        <TextField
          name="passMark"
          label={t("auditTemplates.passMark")}
          hint={t("auditTemplates.passMarkHint")}
          inputMode="decimal"
          required
        />
        <div className="sm:col-span-3">
          <TextField
            name="description"
            label={t("auditTemplates.description")}
            optionalLabel={t("common.optional")}
          />
        </div>
      </div>
    </ActionForm>
  );
}

/** A question on an audit template (ADR-307). */
export function AuditQuestionForm({ action }: { action: Action }) {
  const t = useTranslations();
  return (
    <ActionForm
      action={action}
      submitLabel={t("auditTemplates.addQuestion")}
      pendingLabel={t("common.saving")}
      submitVariant="secondary"
    >
      <div className="grid gap-4 sm:grid-cols-4">
        <TextField name="section" label={t("auditTemplates.section")} required />
        <div className="sm:col-span-2">
          <TextField name="text" label={t("auditTemplates.question")} required />
        </div>
        <TextField
          name="weight"
          label={t("auditTemplates.weight")}
          hint={t("auditTemplates.weightHint")}
          inputMode="numeric"
          defaultValue="1"
          required
        />
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" name="critical" />
        <span>
          {t("auditTemplates.critical")}
          <span className="text-muted block text-xs">{t("auditTemplates.criticalHint")}</span>
        </span>
      </label>
    </ActionForm>
  );
}

type Question = { id: string; section: string; text: string; weight: number; critical: boolean };
type Given = { questionId: string; answer: string; note: string | null };

/** Answer a template audit question by question (ADR-307); saving again changes answers. */
export function AuditAnswersForm({
  action,
  questions,
  given,
}: {
  action: Action;
  questions: Question[];
  given: Given[];
}) {
  const t = useTranslations();
  const byId = new Map(given.map((g) => [g.questionId, g]));
  const sections = [...new Set(questions.map((q) => q.section))];
  return (
    <ActionForm
      action={action}
      submitLabel={t("auditTemplates.saveAnswers")}
      pendingLabel={t("common.saving")}
    >
      {sections.map((section) => (
        <fieldset key={section} className="border-border mb-4 rounded-lg border p-3">
          <legend className="px-1 text-sm font-semibold">{section}</legend>
          <ol className="space-y-3">
            {questions
              .filter((q) => q.section === section)
              .map((q) => {
                const g = byId.get(q.id);
                const i = questions.indexOf(q);
                return (
                  <li key={q.id} data-question={q.text}>
                    <input type="hidden" name={`answers.${i}.questionId`} value={q.id} />
                    <p className="text-sm font-medium">
                      {q.text}
                      {q.critical ? (
                        <span className="text-danger ms-2 text-xs">
                          {t("auditTemplates.knockOut")}
                        </span>
                      ) : null}
                      <span className="text-muted ms-2 text-xs">
                        {t("auditTemplates.weightShort", { weight: q.weight })}
                      </span>
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-4 text-sm">
                      {(["YES", "NO", "NA"] as const).map((v) => (
                        <label key={v} className="flex items-center gap-1">
                          <input
                            type="radio"
                            name={`answers.${i}.answer`}
                            value={v}
                            defaultChecked={g?.answer === v}
                          />
                          {t(`auditTemplates.answers.${v}`)}
                        </label>
                      ))}
                      <input
                        name={`answers.${i}.note`}
                        defaultValue={g?.note ?? ""}
                        placeholder={t("auditTemplates.note")}
                        aria-label={t("auditTemplates.noteFor", { question: q.text })}
                        className="border-border bg-surface min-w-48 flex-1 rounded-md border px-2 py-1 text-sm"
                      />
                    </div>
                  </li>
                );
              })}
          </ol>
        </fieldset>
      ))}
    </ActionForm>
  );
}
