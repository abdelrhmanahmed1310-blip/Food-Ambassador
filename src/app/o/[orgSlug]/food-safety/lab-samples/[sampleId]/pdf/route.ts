import { getLocale, getTranslations } from "next-intl/server";
import { getSample } from "@/modules/foodsafety/lab";
import { labSampleReport } from "@/modules/reports/food-safety";
import { reportFrame } from "@/modules/reports/frame";
import { pdfResponse } from "@/server/pdf/document";
import { reportFormat } from "@/server/pdf/format";
import { renderReport } from "@/server/pdf/report";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The branded lab sample report (ADR-314). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/food-safety/lab-samples/[sampleId]/pdf">,
) {
  const { orgSlug, sampleId } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const data = await getSample(ctx, sampleId);
    const language = (await getLocale()) === "ar" ? "ar" : "en";
    const [t, fmt, frame] = await Promise.all([
      getTranslations(),
      reportFormat(ctx.timeZone),
      reportFrame(ctx, language),
    ]);
    const pdf = await renderReport(labSampleReport(data, frame, t as never, fmt));
    return pdfResponse(request, pdf, `${data.sample.number}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
