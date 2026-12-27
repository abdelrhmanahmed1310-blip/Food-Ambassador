import { consentRegisterCsv } from "@/modules/crm/consent";
import { errorResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Every consent record of the last 12 months as CSV, without names or phone numbers (ADR-318). */
export async function GET(
  _request: Request,
  { params }: RouteContext<"/o/[orgSlug]/settings/privacy/consent.csv">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const to = new Date();
    const csv = await consentRegisterCsv(ctx, new Date(to.getTime() - 365 * 86_400_000), to);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="consent-records.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
