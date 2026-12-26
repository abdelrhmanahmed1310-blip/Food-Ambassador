"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@/components/forms/action-state";
import {
  ActionForm,
  CheckboxGroup,
  SelectField,
  TextField,
  useFormState,
} from "@/components/forms/fields";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;

function ContentArea({ defaultValue }: { defaultValue?: string }) {
  const t = useTranslations("courseMaterial");
  const state = useFormState();
  const error = state.fieldErrors?.content;
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{t("content")}</span>
      <textarea
        name="content"
        rows={12}
        required
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        className="border-border bg-surface w-full rounded-md border px-3 py-2"
      />
      {error ? <span className="text-danger mt-1 block text-xs">{error}</span> : null}
    </label>
  );
}

/** The material's text and pass mark (ADR-313). */
export function MaterialForm({
  action,
  submitLabel,
  defaults = {},
}: {
  action: Action;
  submitLabel: string;
  defaults?: { content?: string; passPercent?: number };
}) {
  const t = useTranslations("courseMaterial");
  const tc = useTranslations("common");
  return (
    <ActionForm action={action} submitLabel={submitLabel} pendingLabel={tc("saving")}>
      <div className="space-y-4">
        <ContentArea defaultValue={defaults.content} />
        <div className="max-w-xs">
          <TextField
            name="passPercent"
            label={t("passPercent")}
            inputMode="numeric"
            defaultValue={String(defaults.passPercent ?? 80)}
            dir="ltr"
            required
          />
        </div>
      </div>
    </ActionForm>
  );
}

export function QuestionForm({ action }: { action: Action }) {
  const t = useTranslations("courseMaterial");
  const tc = useTranslations("common");
  return (
    <ActionForm
      action={action}
      submitLabel={t("addQuestion")}
      pendingLabel={tc("saving")}
      submitVariant="secondary"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <TextField name="prompt" label={t("question")} required />
        </div>
        {[1, 2, 3, 4, 5].map((n) => (
          <TextField
            key={n}
            name={`option${n}`}
            label={t("optionN", { n })}
            optionalLabel={n > 2 ? tc("optional") : undefined}
            required={n <= 2}
          />
        ))}
        <SelectField
          name="correct"
          label={t("correctOption")}
          options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: t("optionN", { n }) }))}
          defaultValue="1"
          required
        />
        <div className="sm:col-span-2">
          <TextField name="explanation" label={t("explanation")} optionalLabel={tc("optional")} />
        </div>
      </div>
    </ActionForm>
  );
}

export function DraftWithAiForm({
  action,
  documents,
}: {
  action: Action;
  documents: Array<{ value: string; label: string }>;
}) {
  const t = useTranslations("courseMaterial");
  return (
    <ActionForm
      action={action}
      submitLabel={t("draftWithAi")}
      pendingLabel={t("drafting")}
      submitVariant="secondary"
    >
      <div className="space-y-4">
        <CheckboxGroup name="documentIds" legend={t("sources")} options={documents} />
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField
            name="language"
            label={t("language")}
            options={[
              { value: "en", label: t("languages.en") },
              { value: "ar", label: t("languages.ar") },
            ]}
            defaultValue="en"
          />
          <TextField
            name="questions"
            label={t("questionCount")}
            inputMode="numeric"
            defaultValue="8"
            dir="ltr"
          />
          <TextField
            name="passPercent"
            label={t("passPercent")}
            inputMode="numeric"
            defaultValue="80"
            dir="ltr"
          />
        </div>
        <p className="text-muted text-xs">{t("aiHint")}</p>
      </div>
    </ActionForm>
  );
}

/** The quiz as staff see it: one choice per question, no answers shown. */
export function QuizForm({
  action,
  questions,
}: {
  action: Action;
  questions: Array<{ id: string; prompt: string; options: string[] }>;
}) {
  const t = useTranslations("courseMaterial");
  return (
    <ActionForm action={action} submitLabel={t("submitQuiz")} pendingLabel={t("scoring")}>
      <ol className="space-y-5">
        {questions.map((q, i) => (
          <li key={q.id}>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">
                {i + 1}. {q.prompt}
              </legend>
              <div className="space-y-1">
                {q.options.map((o, j) => (
                  <label key={j} className="flex items-center gap-2 text-sm">
                    <input type="radio" name={`answer.${q.id}`} value={String(j)} required />
                    <span>{o}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
    </ActionForm>
  );
}
