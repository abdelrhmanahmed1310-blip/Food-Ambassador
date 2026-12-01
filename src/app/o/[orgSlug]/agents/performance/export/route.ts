import { agentPerformanceCsv } from "@/modules/agents/performance-export";
import { errorResponse, exportResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Agent performance by month as CSV, or Excel with ?format=xlsx (ADR-170). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/agents/performance/export">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const months = Number(new URL(request.url).searchParams.get("months") ?? "12");
    const csv = await agentPerformanceCsv(ctx, Number.isFinite(months) ? months : 12);
    return exportResponse(request, csv, "agent-performance.csv");
  } catch (error) {
    return errorResponse(error);
  }
}
