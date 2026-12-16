import { IMPORT_TEMPLATES } from "@/modules/imports/templates";
import { templateResponse, tenantForRoute } from "@/server/routes/tenant-route";

/** Product, opening balance, category, nutrition link, price list, recipe, menu, employee, customer and guest templates, with directions (ADR-272, ADR-274 to ADR-279). */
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
          : kind === "prices"
            ? IMPORT_TEMPLATES.prices
            : kind === "recipes"
              ? IMPORT_TEMPLATES.recipes
              : kind === "menu"
                ? IMPORT_TEMPLATES.menu
                : kind === "employees"
                  ? IMPORT_TEMPLATES.employees
                  : kind === "customers"
                    ? IMPORT_TEMPLATES.customers
                    : kind === "guests"
                      ? IMPORT_TEMPLATES.guests
                      : IMPORT_TEMPLATES.products,
  );
}
