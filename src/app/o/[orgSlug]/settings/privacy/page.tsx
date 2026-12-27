import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Alert, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { consentRegister } from "@/modules/crm/consent";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Privacy & consent: the consent register of the last 12 months, and its export (ADR-318). */
export default async function PrivacyPage({ params }: PageProps<"/o/[orgSlug]/settings/privacy">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "customers.manage")) notFound();
  const to = new Date();
  const from = new Date(to.getTime() - 365 * 86_400_000);
  const [t, reg] = await Promise.all([getTranslations("consent"), consentRegister(ctx, from, to)]);
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Alert tone="info">{t("notLegalAdvice")}</Alert>
        <Card title={t("registerTitle")}>
          <p className="mb-3 text-sm" data-testid="consenting">
            {t("consentingNow", { count: reg.consenting })}
          </p>
          {reg.rows.length === 0 ? (
            <p className="text-muted text-sm">{t("noRecords")}</p>
          ) : (
            <Table label={t("registerTitle")}>
              <thead>
                <tr>
                  <Th>{t("method")}</Th>
                  <Th>{t("change")}</Th>
                  <Th>{t("count")}</Th>
                </tr>
              </thead>
              <tbody data-testid="consent-register">
                {reg.rows.map((r) => (
                  <tr key={`${r.method}-${r.granted}`}>
                    <Td>{t(`methods.${r.method as "TILL"}`)}</Td>
                    <Td>{r.granted ? t("granted") : t("withdrawn")}</Td>
                    <Td className="tabular-nums">{r.count}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <p className="mt-3 text-sm">
            <a
              href={`/o/${orgSlug}/settings/privacy/consent.csv`}
              className="text-primary hover:underline"
              data-testid="consent-csv"
            >
              {t("download")}
            </a>
          </p>
        </Card>
      </div>
    </>
  );
}
