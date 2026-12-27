import { beforeAll, describe, expect, it } from "vitest";
import { createCustomer, eraseCustomer, updateCustomer } from "@/modules/pos/customers";
import { GUEST_TEMPLATE, importGuests } from "@/modules/pos/customer-import";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { consentRegister, consentRegisterCsv, customerConsentHistory } from "./consent";

/** Consent records (ADR-318). */

let ctx: TenantContext;
let cashier: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("consent"));
  cashier = (await addMember(ctx, "cashier", {}, "consent-cashier")).ctx;
});

const history = async (id: string) =>
  (await customerConsentHistory(ctx, id)).map((r) => [r.granted, r.method]).reverse();

describe("consent records (ADR-318)", () => {
  it("records consent given at the till, changes by staff, and withdrawal by erasure", async () => {
    const huda = await createCustomer(cashier, {
      name: "Huda",
      phone: "0501230001",
      marketingConsent: "on",
    });
    const omar = await createCustomer(ctx, { name: "Omar", phone: "0501230002" });
    // No consent given: nothing to record.
    expect(await history(omar.id)).toEqual([]);
    await updateCustomer(ctx, omar.id, { name: "Omar", marketingConsent: "on" });
    // Saving again without a change records nothing more.
    await updateCustomer(ctx, omar.id, { name: "Omar A.", marketingConsent: "on" });
    await updateCustomer(ctx, omar.id, { name: "Omar A." });
    expect(await history(omar.id)).toEqual([
      [true, "STAFF_ENTRY"],
      [false, "STAFF_ENTRY"],
    ]);
    expect(await history(huda.id)).toEqual([[true, "TILL"]]);
    await eraseCustomer(ctx, huda.id);
    expect(await history(huda.id)).toEqual([
      [true, "TILL"],
      [false, "ERASURE"],
    ]);
    // Who recorded it is kept.
    expect((await customerConsentHistory(ctx, omar.id))[0].recordedBy).toBeTruthy();
  });

  it("records consent brought in by an upload", async () => {
    const r = await importGuests(ctx, GUEST_TEMPLATE);
    expect(r.ok).toBe(true);
    const imported = await getDb().consentRecord.count({
      where: { organizationId: ctx.organizationId, method: "IMPORT", granted: true },
    });
    expect(imported).toBeGreaterThan(0);
  });

  it("keeps the evidence unchangeable and free of personal data", async () => {
    const one = await getDb().consentRecord.findFirstOrThrow({
      where: { organizationId: ctx.organizationId },
    });
    await expect(
      getDb().consentRecord.update({ where: { id: one.id }, data: { granted: false } }),
    ).rejects.toThrow();
    await expect(getDb().consentRecord.delete({ where: { id: one.id } })).rejects.toThrow();
    const from = new Date(Date.now() - 86_400_000);
    const to = new Date(Date.now() + 86_400_000);
    const csv = await consentRegisterCsv(ctx, from, to);
    expect(csv.replace(/^\uFEFF/, "").split(/\r?\n/)[0]).toBe(
      "recorded_at,customer_id,purpose,granted,method,recorded_by_user_id",
    );
    expect(csv).not.toContain("0501230001");
    expect(csv).not.toContain("Huda");
    const reg = await consentRegister(ctx, from, to);
    expect(reg.rows).toEqual(
      expect.arrayContaining([{ method: "ERASURE", granted: false, count: 1 }]),
    );
    await expect(consentRegister(cashier, from, to)).rejects.toThrow();
  });
});
