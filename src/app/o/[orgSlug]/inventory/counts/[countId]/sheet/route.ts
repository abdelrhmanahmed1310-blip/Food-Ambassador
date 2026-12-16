import { isUuid } from "@/lib/uuid";
import { countSheet } from "@/modules/inventory/count-import";
import { AppError } from "@/server/errors";
import { templateResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** The count's own sheet with directions, to fill and upload again (ADR-276). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/inventory/counts/[countId]/sheet">,
) {
  const { orgSlug, countId } = await params;
  const ctx = await tenantForRoute(orgSlug);
  if (ctx instanceof Response) return ctx;
  if (!isUuid(countId)) return new Response("Not found", { status: 404 });
  try {
    return await templateResponse(request, await countSheet(ctx, countId));
  } catch (error) {
    if (error instanceof AppError) return new Response("Not found", { status: 404 });
    throw error;
  }
}
