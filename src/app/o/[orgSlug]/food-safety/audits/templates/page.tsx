import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuditTemplateForm } from "@/components/foodsafety/quality-forms";
import { Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { listAuditTemplates } from "@/modules/foodsafety/audit-templates";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createAuditTemplateAction } from "../../quality-actions";

/** Audit templates with weighted questions and knock-outs (ADR-307). */
export default async function AuditTemplatesPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/audits/templates">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) notFound();
  const [t, templates] = await Promise.all([getTranslations(), listAuditTemplates(ctx)]);
  const base = `/o/${orgSlug}/food-safety/audits/templates`;
  return (
    <>
      <PageHeader title={t("auditTemplates.title")} description={t("auditTemplates.hint")} />
      <div className="space-y-6">
        {templates.length === 0 ? (
          <EmptyState title={t("auditTemplates.empty")} />
        ) : (
          <Table label={t("auditTemplates.title")}>
            <thead>
              <tr>
                <Th>{t("auditTemplates.code")}</Th>
                <Th>{t("auditTemplates.name")}</Th>
                <Th>{t("auditTemplates.passMark")}</Th>
                <Th>{t("auditTemplates.questions")}</Th>
                <Th>{t("auditTemplates.used")}</Th>
              </tr>
            </thead>
            <tbody data-testid="audit-templates">
              {templates.map((tpl) => (
                <tr key={tpl.id}>
                  <Td>
                    <Link
                      href={`${base}/${tpl.id}`}
                      className="ltr-value text-primary font-mono text-xs hover:underline"
                    >
                      {tpl.code}
                    </Link>
                  </Td>
                  <Td>{tpl.name}</Td>
                  <Td>
                    <span className="ltr-value">{tpl.passMark.toString()}%</span>
                  </Td>
                  <Td>{tpl._count.questions}</Td>
                  <Td>{tpl._count.audits}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {hasPermission(ctx.grants, "foodsafety.manage") ? (
          <Card title={t("auditTemplates.newTitle")}>
            <AuditTemplateForm action={createAuditTemplateAction.bind(null, orgSlug)} />
          </Card>
        ) : null}
      </div>
    </>
  );
}
