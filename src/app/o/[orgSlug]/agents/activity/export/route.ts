import { agentActivityCsv } from "@/modules/agents/activity";
import { errorResponse, exportResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The agent activity timeline as CSV, or Excel with ?format=xlsx (ADR-188). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/agents/activity/export">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const sp = new URL(request.url).searchParams;
    const csv = await agentActivityCsv(ctx, {
      agent: sp.get("agent") ?? undefined,
      branch: sp.get("branch") ?? undefined,
      type: sp.get("type") ?? undefined,
      from: sp.get("from") ?? undefined,
      to: sp.get("to") ?? undefined,
    });
    return exportResponse(request, csv, "agent-activity.csv");
  } catch (error) {
    return errorResponse(error);
  }
}
