import { getTranslations } from "next-intl/server";
import { platformOperator, statementForPrint } from "@/modules/billing/platform";
import { invoicePdf } from "@/modules/billing/print";
import { pdfResponse, renderPdf } from "@/server/pdf/document";
import { pdfFormat } from "@/server/pdf/format";
import { errorResponse } from "@/server/routes/tenant-route";

/** An issued statement as the platform's invoice, for the operator (ADR-169). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/platform/statements/[statementId]/pdf">,
) {
  const who = await platformOperator();
  if (!who?.ok) return new Response("Not found", { status: 404 });
  const { statementId } = await params;
  try {
    const s = await statementForPrint(who.operator, statementId);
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
