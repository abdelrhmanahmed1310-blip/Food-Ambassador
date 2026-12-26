import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { DraftWithAiForm, MaterialForm, QuestionForm } from "@/components/learning/material-forms";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import {
  approvedDocumentOptions,
  canDraftMaterialWithAi,
  courseMaterial,
} from "@/modules/learning/materials";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  addQuestionAction,
  approveMaterialAction,
  draftMaterialAction,
  removeQuestionAction,
  startMaterialAction,
  updateMaterialAction,
} from "../../../material-actions";

type Question = {
  id: string;
  prompt: string;
  options: unknown;
  correctOption: number;
  explanation: string | null;
};

function QuestionList({
  questions,
  t,
  remove,
}: {
  questions: Question[];
  t: (key: string, values?: Record<string, string | number>) => string;
  remove?: (id: string) => React.ReactNode;
}) {
  return (
    <ol className="space-y-3 text-sm">
      {questions.map((q, i) => (
        <li key={q.id} className="border-border rounded-md border p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="font-medium">
              {i + 1}. {q.prompt}
            </p>
            {remove?.(q.id)}
          </div>
          <ul className="mt-1 space-y-0.5 ps-4">
            {(q.options as string[]).map((o, j) => (
              <li key={j} className={j === q.correctOption ? "font-semibold" : ""}>
                {o}
                {j === q.correctOption ? ` — ${t("correct")}` : ""}
              </li>
            ))}
          </ul>
          {q.explanation ? <p className="text-muted mt-1 text-xs">{q.explanation}</p> : null}
        </li>
      ))}
    </ol>
  );
}

/** A course's material and quiz, its draft and approval (ADR-313). */
export default async function CourseMaterialPage({
  params,
}: PageProps<"/o/[orgSlug]/hr/learning/courses/[courseId]/material">) {
  const { orgSlug, courseId } = await params;
  if (!isUuid(courseId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const data = await notFoundOnAppError(courseMaterial(ctx, courseId));
  const [t, canAi, documents] = await Promise.all([
    getTranslations("courseMaterial"),
    canDraftMaterialWithAi(ctx),
    approvedDocumentOptions(ctx),
  ]);
  const { course, draft, approved, ai, attempts, can } = data;
  const tt = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  return (
    <>
      <PageHeader
        title={`${course.code} — ${course.name}`}
        description={course.delivery === "ONLINE" ? t("onlineHint") : t("notOnlineHint")}
        actions={
          <Link
            href={`/o/${orgSlug}/hr/learning/courses`}
            className="text-primary text-sm hover:underline"
          >
            {t("back")}
          </Link>
        }
      />
      <div className="space-y-6">
        <Card title={t("approvedTitle")}>
          {approved ? (
            <div className="space-y-4" data-testid="approved-material">
              <p className="flex flex-wrap gap-2 text-sm">
                <Badge tone="success">{t("versionNo", { no: approved.versionNo })}</Badge>
                <span className="text-muted">
                  {t("passMark", { percent: approved.passPercent })} ·{" "}
                  {t("attempts", { passed: attempts.passed, failed: attempts.failed })}
                </span>
              </p>
              <div className="text-sm whitespace-pre-line">{approved.content}</div>
              <QuestionList questions={approved.questions} t={tt} />
            </div>
          ) : (
            <p className="text-muted text-sm">{t("noApproved")}</p>
          )}
        </Card>

        {draft ? (
          <Card title={t("draftTitle", { no: draft.versionNo })}>
            <div className="space-y-6" data-testid="draft-material">
              {ai ? (
                <Alert tone="info">
                  <p className="font-medium">{t("aiDraftNotice")}</p>
                  {ai.verifyPoints.length ? (
                    <ul className="mt-2 list-disc ps-5">
                      {ai.verifyPoints.map((p, i) => (
                        <li key={i}>{p}</li>
                      ))}
                    </ul>
                  ) : null}
                </Alert>
              ) : null}
              {can.manage ? (
                <MaterialForm
                  action={updateMaterialAction.bind(null, orgSlug, draft.id)}
                  submitLabel={t("save")}
                  defaults={{ content: draft.content, passPercent: draft.passPercent }}
                />
              ) : (
                <div className="text-sm whitespace-pre-line">{draft.content}</div>
              )}
              <div>
                <h3 className="mb-2 text-sm font-semibold">{t("quiz")}</h3>
                {draft.questions.length === 0 ? (
                  <p className="text-muted text-sm">{t("noQuestions")}</p>
                ) : (
                  <QuestionList
                    questions={draft.questions}
                    t={tt}
                    remove={
                      can.manage
                        ? (id) => (
                            <ConfirmActionButton
                              action={removeQuestionAction.bind(null, orgSlug, draft.id, id)}
                              label={t("remove")}
                              variant="secondary"
                            />
                          )
                        : undefined
                    }
                  />
                )}
              </div>
              {can.manage ? (
                <details>
                  <summary className="text-primary cursor-pointer text-sm">
                    {t("addQuestion")}
                  </summary>
                  <div className="mt-3">
                    <QuestionForm action={addQuestionAction.bind(null, orgSlug, draft.id)} />
                  </div>
                </details>
              ) : null}
              {can.approve ? (
                <ConfirmActionButton
                  action={approveMaterialAction.bind(null, orgSlug, draft.id)}
                  label={t("approve")}
                />
              ) : can.manage ? (
                <Alert tone="info">{t("approveByOther")}</Alert>
              ) : null}
            </div>
          </Card>
        ) : can.manage ? (
          <>
            <Card title={approved ? t("newVersionTitle") : t("writeTitle")}>
              <MaterialForm
                action={startMaterialAction.bind(null, orgSlug, course.id)}
                submitLabel={t("startDraft")}
                defaults={{ content: approved?.content, passPercent: approved?.passPercent }}
              />
            </Card>
            {canAi ? (
              <Card title={t("aiTitle")}>
                {documents.length ? (
                  <DraftWithAiForm
                    action={draftMaterialAction.bind(null, orgSlug, course.id)}
                    documents={documents}
                  />
                ) : (
                  <p className="text-muted text-sm">{t("noApprovedDocuments")}</p>
                )}
              </Card>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}
