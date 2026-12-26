import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { QuizForm } from "@/components/learning/material-forms";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { myAttemptReview, myCourseQuiz } from "@/modules/learning/materials";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import { submitQuizAction } from "../../../hr/learning/material-actions";

/** A course's approved material and its quiz, for the signed-in employee (ADR-313). */
export default async function MyCourseQuizPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/my/training/[courseId]">) {
  const { orgSlug, courseId } = await params;
  const sp = await searchParams;
  if (!isUuid(courseId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const quiz = await notFoundOnAppError(myCourseQuiz(ctx, courseId));
  const attemptId = typeof sp.attempt === "string" && isUuid(sp.attempt) ? sp.attempt : null;
  const [t, format, result] = await Promise.all([
    getTranslations("courseMaterial"),
    getFormatter(),
    attemptId ? myAttemptReview(ctx, attemptId).catch(() => null) : Promise.resolve(null),
  ]);
  return (
    <>
      <PageHeader
        title={`${quiz.course.code} — ${quiz.course.name}`}
        description={quiz.countsAsCompletion ? t("countsHint") : t("practiceHint")}
        actions={
          <Link href={`/o/${orgSlug}/my/training`} className="text-primary text-sm hover:underline">
            {t("back")}
          </Link>
        }
      />
      <div className="space-y-6">
        {result ? (
          <Alert tone={result.passed ? "success" : "error"}>
            <p className="font-medium" data-testid="quiz-result">
              {t(result.passed ? "passedLine" : "failedLine", {
                score: result.scorePercent,
                correct: result.correctCount,
                total: result.total,
              })}
            </p>
            {result.recorded ? <p className="text-sm">{t("recordedLine")}</p> : null}
            {result.review.length ? (
              <ul className="mt-2 list-disc ps-5 text-sm">
                {result.review.map((r, i) => (
                  <li key={i}>
                    {r.prompt} — <strong>{r.answer}</strong>
                    {r.explanation ? <span className="text-muted"> ({r.explanation})</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </Alert>
        ) : null}
        <Card title={t("readFirst")}>
          <div className="text-sm whitespace-pre-line" data-testid="material-content">
            {quiz.material.content}
          </div>
        </Card>
        <Card title={t("quizTitle", { percent: quiz.material.passPercent })}>
          <QuizForm
            action={submitQuizAction.bind(null, orgSlug, courseId, quiz.material.id)}
            questions={quiz.questions}
          />
        </Card>
        {quiz.attempts.length ? (
          <Card title={t("myAttempts")}>
            <ul className="text-sm">
              {quiz.attempts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 py-1">
                  <span className="text-muted">
                    {format.dateTime(a.createdAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </span>
                  <span className="ltr-value tabular-nums">{a.scorePercent.toFixed(2)}%</span>
                  <Badge tone={a.passed ? "success" : "danger"}>
                    {t(a.passed ? "passed" : "failed")}
                  </Badge>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </>
  );
}
