import { agentRunsCsv } from "@/modules/agents/runs-export";
import { errorResponse, exportResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Agent runs as CSV, or Excel with ?format=xlsx (ADR-238). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/agents/runs/export">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const sp = new URL(request.url).searchParams;
    const csv = await agentRunsCsv(ctx, { branch: sp.get("branch") ?? undefined });
    return exportResponse(request, csv, "agent-runs.csv");
  } catch (error) {
    return errorResponse(error);
  }
}
