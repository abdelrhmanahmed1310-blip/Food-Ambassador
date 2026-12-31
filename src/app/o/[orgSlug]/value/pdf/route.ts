import { getLocale, getTranslations } from "next-intl/server";
import { reportFrame } from "@/modules/reports/frame";
import { valuePdf } from "@/modules/value/report";
import { valueReport } from "@/modules/value/service";
import { pdfResponse } from "@/server/pdf/document";
import { reportFormat } from "@/server/pdf/format";
import { renderReport } from "@/server/pdf/report";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The monthly or annual Value Realization report (ADR-322). */
export async function GET(request: Request, { params }: RouteContext<"/o/[orgSlug]/value/pdf">) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const period = new URL(request.url).searchParams.get("period") ?? undefined;
    const data = await valueReport(ctx, period);
    const language = (await getLocale()) === "ar" ? "ar" : "en";
    const [t, fmt, frame] = await Promise.all([
      getTranslations(),
      reportFormat(ctx.timeZone),
      reportFrame(ctx, language),
    ]);
    const pdf = await renderReport(valuePdf(data, frame, t as never, fmt));
    return pdfResponse(request, pdf, `value-${data.period.key}.pdf`);
  } catch (error) {
    return errorResponse(error);
  }
}
