import { getTranslations } from "next-intl/server";
import { creditNotePdf } from "@/modules/billing/print";
import { myCreditNoteForPrint } from "@/modules/billing/service";
import { pdfResponse, renderPdf } from "@/server/pdf/document";
import { pdfFormat } from "@/server/pdf/format";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** One of the organization's credit notes from the platform (ADR-169). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/settings/usage/credit-notes/[creditNoteId]/pdf">,
) {
  const { orgSlug, creditNoteId } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const c = await myCreditNoteForPrint(ctx, creditNoteId);
    const [doc, f] = await Promise.all([getTranslations("documents"), pdfFormat()]);
    const pdf = await renderPdf(creditNotePdf(c, c.statement, doc as never, f));
    return pdfResponse(request, pdf, `${c.number}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
