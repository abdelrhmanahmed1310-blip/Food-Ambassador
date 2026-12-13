import { getTranslations } from "next-intl/server";
import { invoicePdf } from "@/modules/billing/print";
import { myStatementForPrint } from "@/modules/billing/service";
import { pdfResponse, renderPdf } from "@/server/pdf/document";
import { pdfFormat } from "@/server/pdf/format";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The platform's invoice for one of the organization's statements (ADR-169). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/settings/usage/statements/[statementId]/pdf">,
) {
  const { orgSlug, statementId } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const s = await myStatementForPrint(ctx, statementId);
    const [doc, platform, f] = await Promise.all([
      getTranslations("documents"),
      getTranslations("platform"),
      pdfFormat(),
    ]);
    const pdf = await renderPdf(invoicePdf(s, doc as never, platform as never, f));
    return pdfResponse(request, pdf, `${s.invoiceNumber}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
