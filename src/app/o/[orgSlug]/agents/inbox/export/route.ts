import { inboxCsv } from "@/modules/agents/inbox-export";
import { errorResponse, exportResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The agents inbox as CSV, or Excel with ?format=xlsx (ADR-240). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/agents/inbox/export">,
) {
  const { orgSlug } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  try {
    const sp = new URL(request.url).searchParams;
    const csv = await inboxCsv(ctx, {
      status: sp.get("status") ?? undefined,
      snoozed: sp.get("snoozed") === "1",
      agent: sp.get("agent") ?? undefined,
      kind: sp.get("kind") ?? undefined,
      branch: sp.get("branch") ?? undefined,
      mine: sp.get("mine") === "1",
    });
    return exportResponse(request, csv, "agent-inbox.csv");
  } catch (error) {
    return errorResponse(error);
  }
}
