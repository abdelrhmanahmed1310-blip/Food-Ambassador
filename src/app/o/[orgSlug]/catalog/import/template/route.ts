import { IMPORT_TEMPLATES } from "@/modules/imports/templates";
import { templateResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Product, opening balance, category and nutrition link templates, with directions (ADR-272). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/catalog/import/template">,
) {
  const ctx = await tenantForRoute((await params).orgSlug);
  if (ctx instanceof Response) return ctx;
  const kind = new URL(request.url).searchParams.get("kind");
  return templateResponse(
    request,
    kind === "opening"
      ? IMPORT_TEMPLATES.opening
      : kind === "categories"
        ? IMPORT_TEMPLATES.categories
        : kind === "links"
          ? IMPORT_TEMPLATES.links
          : IMPORT_TEMPLATES.products,
  );
}
