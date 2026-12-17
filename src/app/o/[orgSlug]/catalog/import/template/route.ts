import { IMPORT_TEMPLATES, type ImportTemplateKind } from "@/modules/imports/templates";
import { templateResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Every upload template on Catalog → Import, by kind, with directions (ADR-272). */
export async function GET(
  request: Request,
  { params }: RouteContext<"/o/[orgSlug]/catalog/import/template">,
) {
  const ctx = await tenantForRoute((await params).orgSlug);
  if (ctx instanceof Response) return ctx;
  const kind = new URL(request.url).searchParams.get("kind") ?? "products";
  const template = Object.hasOwn(IMPORT_TEMPLATES, kind)
    ? IMPORT_TEMPLATES[kind as ImportTemplateKind]
    : IMPORT_TEMPLATES.products;
  return templateResponse(request, template);
}
