import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { assertDocumentCurrency } from "@/modules/fx/service";
import {
  fileTooLarge,
  missingColumns,
  parseImport,
  rowErrors,
  type ImportResult,
  type RowError,
} from "@/modules/inventory/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { customerSchema } from "./service";

/**
 * Business customers by upload (DECISIONS.md ADR-279): the accounts a
 * caterer or wholesaler invoices, with their VAT number and e-invoice
 * address (ADR-072). New customers only — an existing code is an error, so an
 * import never changes a customer. Checked with the customer page's own
 * schema; all-or-nothing. Needs b2b.manage.
 */

export const MAX_CUSTOMER_ROWS = 2000;

export const CUSTOMER_TEMPLATE = toCsv(
  [
    "code",
    "name",
    "name_ar",
    "vat_number",
    "cr_number",
    "email",
    "phone",
    "street",
    "building_number",
    "district",
    "city",
    "postal_code",
    "country_code",
    "payment_terms_days",
    "currency",
  ],
  [
    [
      "ACME",
      "Acme Catering",
      "أكمي للتموين",
      "300000000000003",
      "1010123456",
      "ap@acme.example",
      "+966112345678",
      "King Fahd Rd",
      "1234",
      "Olaya",
      "Riyadh",
      "12211",
      "SA",
      "30",
      "",
    ],
  ],
);

const COLUMNS: Record<string, string> = {
  code: "code",
  name: "name",
  nameAr: "name_ar",
  taxId: "vat_number",
  crNumber: "cr_number",
  email: "email",
  phone: "phone",
  address: "address",
  street: "street",
  buildingNumber: "building_number",
  district: "district",
  city: "city",
  postalCode: "postal_code",
  countryCode: "country_code",
  paymentTermsDays: "payment_terms_days",
  currency: "currency",
};
const columnFor = (path: string) => COLUMNS[path] ?? path;

export async function importBusinessCustomers(
  ctx: TenantContext,
  text: string,
): Promise<ImportResult> {
  assertPermission(ctx.grants, "b2b.manage");
  const parsed = parseImport(text);
  if (!parsed)
    return { ok: false, imported: 0, errors: [{ row: 0, column: "", message: "csvMalformed" }] };
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_CUSTOMER_ROWS)
    return fileTooLarge(records.length);
  const missing = missingColumns(headers, ["code", "name"]);
  if (missing) return missing;

  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const taken = new Set(
      (await tx.customer.findMany({ where: { organizationId: org }, select: { code: true } })).map(
        (c) => c.code.toUpperCase(),
      ),
    );
    const errors: RowError[] = [];
    const seen = new Set<string>();
    const valid: Prisma.CustomerCreateManyInput[] = [];
    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const result = customerSchema.safeParse({
        code: r.code ?? "",
        name: r.name ?? "",
        nameAr: r.name_ar,
        taxId: r.vat_number,
        email: r.email,
        phone: r.phone,
        address: r.address,
        crNumber: r.cr_number,
        street: r.street,
        buildingNumber: r.building_number,
        district: r.district,
        city: r.city,
        postalCode: r.postal_code,
        countryCode: r.country_code,
        paymentTermsDays: r.payment_terms_days,
        currency: r.currency,
      });
      if (!result.success) {
        for (const issue of result.error.issues)
          errors.push({ row, column: columnFor(String(issue.path[0])), message: issue.message });
        continue;
      }
      const { paymentTermsDays, currency, ...c } = result.data;
      if (taken.has(c.code)) errors.push({ row, column: "code", message: "codeTaken" });
      else if (seen.has(c.code))
        errors.push({ row, column: "code", message: "codeDuplicateInFile" });
      seen.add(c.code);
      if (currency)
        try {
          assertDocumentCurrency(ctx, currency);
        } catch (error) {
          errors.push(
            ...rowErrors(row, error, () => "currency").map((e) => ({ ...e, column: "currency" })),
          );
          continue;
        }
      if (c.countryCode === "SA" && c.postalCode && !/^\d{5}$/.test(c.postalCode))
        errors.push({ row, column: "postal_code", message: "invalid" });
      valid.push({
        ...c,
        organizationId: org,
        paymentTermsDays: paymentTermsDays === undefined ? null : Number(paymentTermsDays),
        currency: currency && currency !== ctx.baseCurrency ? currency : null,
      });
    }
    errors.sort((a, b) => a.row - b.row);
    if (errors.length > 0) return { ok: false, imported: 0, errors };
    await tx.customer.createMany({ data: valid });
    await recordAudit(tx, actorOf(ctx), {
      action: "customer.imported",
      entityType: "customer",
      changes: { count: valid.length },
    });
    return { ok: true, imported: valid.length, errors: [] };
  });
}
