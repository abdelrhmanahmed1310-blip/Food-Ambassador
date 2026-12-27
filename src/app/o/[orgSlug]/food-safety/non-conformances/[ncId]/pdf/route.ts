import { getLocale, getTranslations } from "next-intl/server";
import { getNonConformance } from "@/modules/foodsafety/nonconformances";
import { nonConformanceReport } from "@/modules/reports/food-safety";
import { reportFrame } from "@/modules/reports/frame";
import { pdfResponse } from "@/server/pdf/document";
import { reportFormat } from "@/server/pdf/format";
import { renderReport } from "@/server/pdf/report";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The branded non-conformance and CAPA report (ADR-314). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/food-safety/non-conformances/[ncId]/pdf">,
) {
  const { orgSlug, ncId } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const nc = await getNonConformance(ctx, ncId);
    const language = (await getLocale()) === "ar" ? "ar" : "en";
    const [t, fmt, frame] = await Promise.all([
      getTranslations(),
      reportFormat(ctx.timeZone),
      reportFrame(ctx, language),
    ]);
    const pdf = await renderReport(nonConformanceReport(nc, frame, t as never, fmt));
    return pdfResponse(request, pdf, `${nc.number}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
