import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { AuditQuestionForm } from "@/components/foodsafety/quality-forms";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { getAuditTemplate } from "@/modules/foodsafety/audit-templates";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import { addAuditQuestionAction, removeAuditQuestionAction } from "../../../quality-actions";

/** An audit template's questions by section (ADR-307). */
export default async function AuditTemplatePage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/audits/templates/[templateId]">) {
  const { orgSlug, templateId } = await params;
  if (!isUuid(templateId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const { template, questions, canEdit } = await notFoundOnAppError(
    getAuditTemplate(ctx, templateId),
  );
  const t = await getTranslations();
  const sections = [...new Set(questions.map((q) => q.section))];
  const total = questions.reduce((n, q) => n + q.weight, 0);
  return (
    <>
      <PageHeader
        title={`${template.code} — ${template.name}`}
        description={t("auditTemplates.passLine", { mark: template.passMark.toString(), total })}
      />
      <div className="space-y-6">
        {template.description ? <p className="text-sm">{template.description}</p> : null}
        {questions.length === 0 ? (
          <EmptyState title={t("auditTemplates.noQuestions")} />
        ) : (
          sections.map((section) => (
            <Card key={section} title={section}>
              <ol className="divide-border divide-y" data-testid="template-questions">
                {questions
                  .filter((q) => q.section === section)
                  .map((q) => (
                    <li
                      key={q.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <span>
                        {q.text}{" "}
                        <span className="text-muted text-xs">
                          {t("auditTemplates.weightShort", { weight: q.weight })}
                        </span>
                        {q.critical ? (
                          <span className="ms-2">
                            <Badge tone="danger">{t("auditTemplates.knockOut")}</Badge>
                          </span>
                        ) : null}
                      </span>
                      {canEdit ? (
                        <ConfirmActionButton
                          action={removeAuditQuestionAction.bind(null, orgSlug, template.id, q.id)}
                          label={t("common.remove")}
                          variant="secondary"
                        />
                      ) : null}
                    </li>
                  ))}
              </ol>
            </Card>
          ))
        )}
        {canEdit ? (
          <Card title={t("auditTemplates.addQuestion")}>
            <AuditQuestionForm action={addAuditQuestionAction.bind(null, orgSlug, template.id)} />
            <p className="text-muted mt-2 text-xs">{t("auditTemplates.editHint")}</p>
          </Card>
        ) : null}
      </div>
    </>
  );
}
