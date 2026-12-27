import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { TrainingSection } from "@/components/learning/training-section";
import Link from "next/link";
import { Card, PageHeader } from "@/components/ui/primitives";
import { myQuizCourses } from "@/modules/learning/materials";
import { myTraining } from "@/modules/learning/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** The signed-in employee's training and certificates (ADR-125). */
export default async function MyTrainingPage({ params }: PageProps<"/o/[orgSlug]/my/training">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  const data = await myTraining(ctx).catch(() => null);
  if (!data) notFound();
  const [t, locale, quizzes] = await Promise.all([
    getTranslations("learning"),
    getLocale(),
    myQuizCourses(ctx).catch(() => []),
  ]);
  return (
    <>
      <PageHeader title={t("myTraining")} />
      {quizzes.length ? (
        <div className="mb-6">
          <Card title={t("quizzesTitle")}>
            <ul className="space-y-1 text-sm" data-testid="my-quizzes">
              {quizzes.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`/o/${orgSlug}/my/training/${c.id}`}
                    className="text-primary hover:underline"
                  >
                    {c.code} — {(locale === "ar" && c.nameAr) || c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}
      <TrainingSection ctx={ctx} data={data} locale={locale} orgSlug={orgSlug} manage={false} />
    </>
  );
}
