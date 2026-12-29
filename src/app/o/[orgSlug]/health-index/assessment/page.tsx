import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/primitives";
import { DIMENSIONS, QUESTIONS } from "@/modules/health-index/rules";
import { canSeeHealthIndex, selfAssessment } from "@/modules/health-index/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { saveSelfAssessmentAction } from "../actions";

/** The Health Index self-assessment (ADR-316): good practices, as the business says. */
export default async function SelfAssessmentPage({
  params,
}: PageProps<"/o/[orgSlug]/health-index/assessment">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeHealthIndex(ctx)) notFound();
  const [t, format, questions] = await Promise.all([
    getTranslations("healthIndex"),
    getFormatter(),
    selfAssessment(ctx),
  ]);
  const levels = [
    { value: "4", label: t("practiceLevels.4") },
    { value: "3", label: t("practiceLevels.3") },
    { value: "2", label: t("practiceLevels.2") },
    { value: "1", label: t("practiceLevels.1") },
    { value: "0", label: t("practiceLevels.0") },
    { value: "NA", label: t("practiceLevels.NA") },
  ];
  const answered = questions.filter((q) => q.level !== undefined && !q.expired).length;
  return (
    <>
      <PageHeader title={t("assessmentTitle")} description={t("assessmentIntro")} />
      <div className="space-y-6">
        <Alert tone="info">{t("assessmentNote")}</Alert>
        <p className="text-sm" data-testid="assessment-progress">
          {t("assessmentProgress", { answered, total: questions.length })}
          {" · "}
          <Link href={`/o/${orgSlug}/health-index`} className="text-primary hover:underline">
            {t("backToIndex")}
          </Link>
        </p>
        <ActionForm
          action={saveSelfAssessmentAction.bind(null, orgSlug)}
          submitLabel={t("saveAnswers")}
        >
          {DIMENSIONS.map((d) => (
            <Card key={d} title={t(`dimensions.${d}`)}>
              <div className="space-y-5">
                {questions
                  .filter((q) => QUESTIONS[q.question] === d)
                  .map((q) => (
                    <div
                      key={q.question}
                      className="space-y-2"
                      data-testid={`question-${q.question}`}
                    >
                      <p className="text-sm font-medium">{t(`questions.${q.question}`)}</p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <SelectField
                          name={q.question}
                          label={t("practiceLevel")}
                          options={levels}
                          placeholder={t("notAnsweredOption")}
                          defaultValue={
                            q.level === undefined ? "" : q.level === null ? "NA" : String(q.level)
                          }
                        />
                        <TextField
                          name={`note.${q.question}`}
                          label={t("answerNote")}
                          defaultValue={q.note}
                          optionalLabel={t("optional")}
                        />
                      </div>
                      {q.answeredAt ? (
                        <p className="text-muted text-xs">
                          {t("answeredBy", {
                            name: q.answeredBy ?? "—",
                            date: format.dateTime(q.answeredAt, {
                              dateStyle: "medium",
                              timeZone: ctx.timeZone,
                            }),
                          })}
                          {q.expired ? (
                            <span className="ms-2">
                              <Badge tone="warning">{t("answerExpired")}</Badge>
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                    </div>
                  ))}
              </div>
            </Card>
          ))}
        </ActionForm>
      </div>
    </>
  );
}
