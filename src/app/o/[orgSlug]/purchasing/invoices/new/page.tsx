import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { InvoiceCaptureForm } from "@/components/invoices/capture-form";
import { InvoiceForm } from "@/components/invoices/forms";
import { Card, PageHeader } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { currencyChoices } from "@/modules/fx/rules";
import { canReadDocuments } from "@/modules/assistant/documents";
import { invoiceFormOptions } from "@/modules/invoices/service";
import { listCompanies } from "@/modules/organizations/companies";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { captureInvoiceAction, createInvoiceAction } from "../actions";

export default async function NewInvoicePage({
  params,
}: PageProps<"/o/[orgSlug]/purchasing/invoices/new">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "invoices.manage")) notFound();
  const [t, locale, options, companies, photos] = await Promise.all([
    getTranslations(),
    getLocale(),
    invoiceFormOptions(ctx),
    listCompanies(ctx),
    canReadDocuments(ctx.organizationId),
  ]);
  const supplierOptions = options.suppliers.map((s) => ({
    value: s.id,
    label: `${s.code} — ${(locale === "ar" && s.nameAr) || s.name}`,
  }));
  const companyOptions = companies.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  return (
    <>
      <PageHeader title={t("invoices.new")} description={t("invoices.newHint")} />
      <div className="space-y-6">
        <Card title={t("invoiceCapture.title")}>
          {photos ? (
            <>
              <p className="text-muted mb-4 text-sm">{t("invoiceCapture.hint")}</p>
              <InvoiceCaptureForm
                action={captureInvoiceAction.bind(null, orgSlug)}
                suppliers={supplierOptions}
                companies={companyOptions}
              />
            </>
          ) : (
            <p className="text-muted text-sm">{t("invoiceCapture.needsAssistant")}</p>
          )}
        </Card>
        <Card title={t("invoiceCapture.byHand")}>
          <InvoiceForm
            action={createInvoiceAction.bind(null, orgSlug)}
            currency={t("fx.invoiceCurrency")}
            currencies={currencyChoices(ctx.baseCurrency)}
            submitLabel={t("invoices.create")}
            companies={companyOptions}
            suppliers={supplierOptions}
          />
        </Card>
      </div>
    </>
  );
}
