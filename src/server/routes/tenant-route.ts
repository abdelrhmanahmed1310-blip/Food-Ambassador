import "server-only";
import { csvToXlsx, templateWorkbook, type TemplateDirections } from "@/lib/xlsx";
import { headers } from "next/headers";
import { resolveTenantContext, type TenantContext } from "@/modules/tenancy/context";
import { getCurrentUser } from "@/server/auth/session";
import { withSystemTx } from "@/server/db/transactions";
import { AppError } from "@/server/errors";

/**
 * Route-handler equivalent of requireTenant(): returns a context or an HTTP
 * response (401 when signed out, 404 when not a member — never revealing
 * whether the organization exists).
 */
export async function tenantForRoute(slug: string): Promise<TenantContext | Response> {
  const user = await getCurrentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const ctx = await withSystemTx((tx) => resolveTenantContext(tx, user.id, slug, requestId));
  return ctx ?? new Response("Not found", { status: 404 });
}

/**
 * A CSV export, or the same rows as an Excel workbook when the request asks
 * for `?format=xlsx` (ADR-089).
 */
export async function exportResponse(
  request: Request,
  csv: string,
  filename: string,
): Promise<Response> {
  if (new URL(request.url).searchParams.get("format") !== "xlsx") return csvResponse(csv, filename);
  const xlsx = await csvToXlsx(csv, filename.replace(/\.csv$/, "").slice(0, 31));
  return new Response(xlsx as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename.replace(/\.csv$/, ".xlsx")}"`,
      "Cache-Control": "no-store",
    },
  });
}

export function csvResponse(csv: string, filename: string): Response {
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

/** Map permission/visibility errors to HTTP statuses for route handlers. */
export function errorResponse(error: unknown): Response {
  if (error instanceof AppError)
    return new Response(error.code, {
      status: error.code === "FORBIDDEN" ? 403 : error.httpStatus,
    });
  throw error;
}

/**
 * An import template (ADR-272): an Excel workbook with the Data and
 * Directions sheets, or the plain CSV with ?format=csv.
 */
export async function templateResponse(
  request: Request,
  template: { csv: string; file: string; directions: TemplateDirections },
): Promise<Response> {
  if (new URL(request.url).searchParams.get("format") === "csv")
    return csvResponse(template.csv, `${template.file}.csv`);
  const xlsx = await templateWorkbook(template.csv, template.directions);
  return new Response(xlsx as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${template.file}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
