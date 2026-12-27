import { getTranslations } from "next-intl/server";

/** Download a branded PDF report (ADR-314). */
export async function ReportPdfLink({ href }: { href: string }) {
  const t = await getTranslations("fsReports");
  return (
    <a
      href={href}
      className="border-border text-primary rounded-md border px-3 py-1 text-sm hover:underline print:hidden"
      data-testid="report-pdf"
    >
      {t("downloadPdf")}
    </a>
  );
}
