import { getTranslations } from "next-intl/server";
import { creditNoteForPrint, platformOperator } from "@/modules/billing/platform";
import { creditNotePdf } from "@/modules/billing/print";
import { pdfResponse, renderPdf } from "@/server/pdf/document";
import { pdfFormat } from "@/server/pdf/format";
import { errorResponse } from "@/server/routes/tenant-route";

/** A credit note from the platform, for the operator (ADR-169). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/platform/credit-notes/[creditNoteId]/pdf">,
) {
  const who = await platformOperator();
  if (!who?.ok) return new Response("Not found", { status: 404 });
  const { creditNoteId } = await params;
  try {
    const c = await creditNoteForPrint(who.operator, creditNoteId);
    const [doc, f] = await Promise.all([getTranslations("documents"), pdfFormat()]);
    const pdf = await renderPdf(creditNotePdf(c, c.statement, doc as never, f));
    return pdfResponse(request, pdf, `${c.number}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
