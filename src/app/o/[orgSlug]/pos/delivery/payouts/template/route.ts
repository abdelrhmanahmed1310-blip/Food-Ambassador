import { IMPORT_TEMPLATES } from "@/modules/imports/templates";
import { templateResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The delivery payout template, with directions (ADR-272). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/pos/delivery/payouts/template">,
) {
  const ctx = await tenantForRoute((await params).orgSlug);
  if (ctx instanceof Response) return ctx;
  return templateResponse(request, IMPORT_TEMPLATES.payouts);
}
