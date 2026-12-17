import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { importGuests, GUEST_TEMPLATE } from "@/modules/pos/customer-import";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { CUSTOMER_TEMPLATE, importBusinessCustomers } from "./import";

/** Business customers and guests by upload (ADR-279). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("customer-import"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("business customer upload (ADR-279)", () => {
  it("imports its own template, with the e-invoice address", async () => {
    const r = await importBusinessCustomers(ctx, CUSTOMER_TEMPLATE);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    const c = await getDb().customer.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, code: "ACME" },
    });
    expect(c).toMatchObject({
      name: "Acme Catering",
      taxId: "300000000000003",
      buildingNumber: "1234",
      postalCode: "12211",
      countryCode: "SA",
      paymentTermsDays: 30,
      currency: null,
    });
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const head = [
      "code",
      "name",
      "building_number",
      "postal_code",
      "payment_terms_days",
      "currency",
    ];
    const r = await importBusinessCustomers(
      ctx,
      toCsv(head, [
        ["NEW1", "New", "", "", "", ""],
        ["ACME", "Again", "", "", "", ""],
        ["NEW2", "", "12", "123", "400", ""],
        ["NEW1", "Twice", "", "", "", ""],
        ["NEW3", "Odd currency", "", "", "", "XYZ"],
      ]),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "code", "codeTaken"],
      [3, "name", "required"],
      [3, "payment_terms_days", "invalidNumber"],
      [3, "building_number", "invalid"],
      [4, "code", "codeDuplicateInFile"],
      [5, "currency", expect.any(String)],
    ]);
    expect(await getDb().customer.count({ where: { organizationId: ctx.organizationId } })).toBe(1);
  });

  it("is for people who manage business customers", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(importBusinessCustomers(cashier, CUSTOMER_TEMPLATE), "FORBIDDEN");
  });
});

describe("guest upload (ADR-279)", () => {
  it("imports its own template: phones made international, consent only where given", async () => {
    const r = await importGuests(ctx, GUEST_TEMPLATE);
    expect(r).toMatchObject({ ok: true, imported: 2 });
    const guests = await getDb().posCustomer.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { name: "asc" },
    });
    expect(guests.map((g) => [g.name, g.phone, g.marketingConsent, g.consentAt !== null])).toEqual([
      ["Khalid", "+966500000011", false, false],
      ["Nora Saleh", "+966500000010", true, true],
    ]);
    // The audit keeps counts, never personal data.
    const audit = await getDb().auditEvent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, action: "pos_customer.imported" },
    });
    expect(JSON.stringify(audit.changes)).not.toContain("500000010");
  });

  it("refuses phones already on file or repeated, bad phones and unknown consent", async () => {
    const r = await importGuests(
      ctx,
      toCsv(
        ["name", "phone", "email", "marketing_consent"],
        [
          ["Nora again", "0500000010", "", ""],
          ["Bad phone", "12345", "", ""],
          ["Twice", "+966500000099", "", ""],
          ["Twice too", "+966 50 000 0099", "x@", "maybe"],
        ],
      ),
    );
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [1, "phone", "phoneTaken"],
      [2, "phone", "invalidPhone"],
      [4, "email", expect.any(String)],
      [4, "phone", "phoneDuplicateInFile"],
      [4, "marketing_consent", "csvInvalidChoice"],
    ]);
  });

  it("is for people who manage customers", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(importGuests(cashier, GUEST_TEMPLATE), "FORBIDDEN");
  });
});
