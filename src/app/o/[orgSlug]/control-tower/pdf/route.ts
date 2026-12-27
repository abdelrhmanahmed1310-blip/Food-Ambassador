import { getLocale, getTranslations } from "next-intl/server";
import { controlTower } from "@/modules/controltower/service";
import { controlTowerReport } from "@/modules/reports/food-safety";
import { reportFrame } from "@/modules/reports/frame";
import { pdfResponse } from "@/server/pdf/document";
import { reportFormat } from "@/server/pdf/format";
import { renderReport } from "@/server/pdf/report";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The branded Control Tower report (ADR-314). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/control-tower/pdf">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const data = await controlTower(ctx);
    const language = (await getLocale()) === "ar" ? "ar" : "en";
    const [t, fmt, frame] = await Promise.all([
      getTranslations(),
      reportFormat(ctx.timeZone),
      reportFrame(ctx, language),
    ]);
    const pdf = await renderReport(controlTowerReport(data, frame, t as never, fmt));
    return pdfResponse(request, pdf, `control-tower-${data.today}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
