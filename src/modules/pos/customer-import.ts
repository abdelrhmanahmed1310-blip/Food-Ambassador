import "server-only";
import { z } from "zod";
import { toCsv } from "@/lib/csv";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import {
  fileTooLarge,
  missingColumns,
  parseImport,
  type ImportResult,
  type RowError,
} from "@/modules/inventory/csv";
import { emailSchema, requiredText } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { normalizePhone } from "./loyalty-rules";

/**
 * Guests by upload (DECISIONS.md ADR-279): a guest list brought over from a
 * previous till or loyalty system. A guest is a name and a phone number
 * (ADR-068); a phone already on file is an error, so an import never
 * changes a guest. Marketing consent (PDPL) is recorded only where the file
 * says yes, with the time of the import, and the audit keeps counts only —
 * never personal data. All-or-nothing. Needs customers.manage.
 */

export const MAX_GUEST_ROWS = 5000;

export const GUEST_TEMPLATE = toCsv(
  ["name", "phone", "email", "marketing_consent"],
  [
    ["Nora Saleh", "+966500000010", "nora@example.com", "yes"],
    ["Khalid", "0500000011", "", "no"],
  ],
);

const YES = new Set(["yes", "y", "true", "1", "نعم"]);
const NO = new Set(["no", "n", "false", "0", "لا", ""]);

const guestSchema = z.object({
  name: requiredText(120),
  email: z
    .union([emailSchema, z.literal("")])
    .optional()
    .transform((v) => v || null),
});

export async function importGuests(ctx: TenantContext, text: string): Promise<ImportResult> {
  assertPermission(ctx.grants, "customers.manage");
  const parsed = parseImport(text);
  if (!parsed)
    return { ok: false, imported: 0, errors: [{ row: 0, column: "", message: "csvMalformed" }] };
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_GUEST_ROWS) return fileTooLarge(records.length);
  const missing = missingColumns(headers, ["name", "phone"]);
  if (missing) return missing;

  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = ctx.organizationId;
    const phones = new Set(
      (
        await tx.posCustomer.findMany({
          where: { organizationId: org, phone: { not: null } },
          select: { phone: true },
        })
      ).map((c) => c.phone!),
    );
    const errors: RowError[] = [];
    const seen = new Set<string>();
    const now = new Date();
    const valid: Array<{
      organizationId: string;
      name: string;
      phone: string;
      email: string | null;
      marketingConsent: boolean;
      consentAt: Date | null;
    }> = [];
    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const result = guestSchema.safeParse({ name: r.name ?? "", email: (r.email ?? "").trim() });
      const phone = normalizePhone(r.phone ?? "");
      const consentCell = (r.marketing_consent ?? "").trim().toLowerCase();
      let bad = false;
      if (!result.success) {
        for (const issue of result.error.issues)
          errors.push({ row, column: String(issue.path[0]), message: issue.message });
        bad = true;
      }
      if (!phone) {
        errors.push({ row, column: "phone", message: "invalidPhone" });
        bad = true;
      } else if (phones.has(phone)) {
        errors.push({ row, column: "phone", message: "phoneTaken" });
        bad = true;
      } else if (seen.has(phone)) {
        errors.push({ row, column: "phone", message: "phoneDuplicateInFile" });
        bad = true;
      }
      if (phone) seen.add(phone);
      if (!YES.has(consentCell) && !NO.has(consentCell)) {
        errors.push({
          row,
          column: "marketing_consent",
          message: "csvInvalidChoice",
          value: r.marketing_consent ?? "",
          allowed: ["yes", "no"],
        });
        bad = true;
      }
      if (bad || !result.success || !phone) continue;
      const consent = YES.has(consentCell);
      valid.push({
        organizationId: org,
        name: result.data.name,
        phone,
        email: result.data.email,
        marketingConsent: consent,
        consentAt: consent ? now : null,
      });
    }
    errors.sort((a, b) => a.row - b.row);
    if (errors.length > 0) return { ok: false, imported: 0, errors };
    const created = await tx.posCustomer.createManyAndReturn({
      data: valid,
      select: { id: true, marketingConsent: true },
    });
    // Consent brought in by the file is recorded as imported (ADR-318).
    const consenting = created.filter((c) => c.marketingConsent);
    if (consenting.length)
      await tx.consentRecord.createMany({
        data: consenting.map((c) => ({
          organizationId: org,
          customerId: c.id,
          purpose: "MARKETING",
          granted: true,
          method: "IMPORT",
          recordedByUserId: ctx.userId,
        })),
      });
    // Counts only: the audit outlives an erasure (PDPL).
    await recordAudit(tx, actorOf(ctx), {
      action: "pos_customer.imported",
      entityType: "pos_customer",
      changes: {
        count: valid.length,
        withConsent: valid.filter((v) => v.marketingConsent).length,
      },
    });
    return { ok: true, imported: valid.length, errors: [] };
  });
}
