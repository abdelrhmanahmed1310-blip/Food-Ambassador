import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordUsage, saveUsageLimits } from "@/modules/usage/service";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import {
  archivePlan,
  assignPlan,
  generateStatements,
  creditNoteForPrint,
  giveCreditNote,
  issueStatement,
  listStatements,
  recordPayment,
  saveBillingProfile,
  savePlan,
  setOrganizationTax,
  statementForPrint,
  voidPayment,
  type PlatformOperator,
} from "./platform";
import { invoicePdf, creditNotePdf } from "./print";
import {
  myBilling,
  myCreditNoteForPrint,
  myStatementForPrint,
  remindOverdueStatements,
  warnUsageLimits,
} from "./service";
import { renderPdf } from "@/server/pdf/document";

/** Plans and prices from the platform operator, statements and limit warnings (ADR-147). */

let ctx: TenantContext;
let other: TenantContext;
const op: PlatformOperator = {
  id: "00000000-0000-7000-8000-000000000001",
  email: "ops@example.com",
};
const month = () => businessDate("Africa/Cairo").slice(0, 7);
const code = `T${Date.now().toString(36).toUpperCase()}`;

beforeAll(async () => {
  ({ ctx } = await createTenant("billing"));
  ({ ctx: other } = await createTenant("billing-other"));
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("plans and statements (ADR-147)", () => {
  it("bills each organization on its plan from its own metered usage, and fixes it once issued", async () => {
    const plan = await savePlan(op, {
      code,
      name: "Pro",
      currency: "SAR",
      monthlyFee: "499",
      pricing: { "agent.actions": { included: "2", unitPrice: "0.5" } },
    });
    await assignPlan(op, ctx.organizationId, plan.id);
    await recordUsage(ctx.organizationId, "agent.actions", 12, "REPLENISHMENT");
    await recordUsage(other.organizationId, "agent.actions", 999, "REPLENISHMENT"); // no plan: no statement
    const r = await generateStatements(op, month());
    expect(r.made).toBeGreaterThanOrEqual(1);
    const mine = (await listStatements(op, month())).find(
      (s) => s.organizationId === ctx.organizationId,
    )!;
    expect(mine.total.toString()).toBe("504");
    expect(mine.status).toBe("DRAFT");
    expect(
      (await listStatements(op, month())).some((s) => s.organizationId === other.organizationId),
    ).toBe(false);

    // The organization sees its plan and statements; others in it without settings rights do not.
    const view = await myBilling(ctx);
    expect([view.plan?.name, view.statements[0].total.toString()]).toEqual(["Pro", "504"]);
    const cook = (await addMember(ctx, "kitchen", {}, "billing-cook")).ctx;
    await expectAppError(myBilling(cook), "FORBIDDEN");

    // A draft follows new usage; an issued statement does not change.
    await recordUsage(ctx.organizationId, "agent.actions", 2, "REPLENISHMENT");
    await generateStatements(op, month());
    expect((await myBilling(ctx)).statements[0].total.toString()).toBe("505");
    // Issuing makes an invoice, which needs the platform's seller details (ADR-169).
    await getDb().platformBillingProfile.deleteMany({});
    await expectAppError(issueStatement(op, mine.id), "BUSINESS_RULE_VIOLATION");
    await saveBillingProfile(op, {
      legalName: "Food Ambassador Platform Co",
      address: "1 King Fahd Rd\nRiyadh 12211",
      vatNumber: "300000000000003",
      crNumber: "1010101010",
    });
    await issueStatement(op, mine.id);
    await recordUsage(ctx.organizationId, "agent.actions", 100, "REPLENISHMENT");
    await generateStatements(op, month());
    const fixed = (await myBilling(ctx)).statements[0];
    expect([fixed.status, fixed.total.toString(), fixed.issuedBy]).toEqual([
      "ISSUED",
      "505",
      op.email,
    ]);
    await expectAppError(issueStatement(op, mine.id), "BUSINESS_RULE_VIOLATION");
    await expect(
      getDb().billingStatement.update({ where: { id: mine.id }, data: { total: "1" } }),
    ).rejects.toThrow();
    // A plan in use cannot be archived.
    await expectAppError(archivePlan(op, plan.id), "BUSINESS_RULE_VIOLATION");
    await expectAppError(generateStatements(op, "2026-13"), "BUSINESS_RULE_VIOLATION");
  });

  it("adds the operator's tax, records payments against issued statements and voids them (ADR-166)", async () => {
    const plan = await savePlan(op, {
      code: `${code}X`,
      name: "Taxed",
      currency: "SAR",
      monthlyFee: "100",
    });
    await assignPlan(op, other.organizationId, plan.id);
    await expectAppError(
      setOrganizationTax(op, other.organizationId, { label: "VAT", percent: "" }),
      "VALIDATION_FAILED",
    );
    await setOrganizationTax(op, other.organizationId, { label: "VAT 15%", percent: "15" });
    const m = "2026-01";
    await generateStatements(op, m);
    const draft = (await listStatements(op, m)).find(
      (s) => s.organizationId === other.organizationId,
    )!;
    expect(
      [draft.subtotal, draft.taxLabel, draft.taxAmount, draft.total].map((v) => v?.toString()),
    ).toEqual(["100", "VAT 15%", "15", "115"]);
    expect(draft.position).toBeNull();
    // Drafts follow a change of tax.
    await setOrganizationTax(op, other.organizationId, { label: "", percent: "" });
    await generateStatements(op, m);
    const untaxed = (await listStatements(op, m)).find((s) => s.id === draft.id)!;
    expect([untaxed.taxLabel, untaxed.total.toString()]).toEqual([null, "100"]);
    await setOrganizationTax(op, other.organizationId, { label: "VAT 15%", percent: "15" });
    await generateStatements(op, m);

    const pay = { amount: "50", paidOn: "2026-02-03", method: "BANK_TRANSFER", reference: "TT-1" };
    await expectAppError(recordPayment(op, draft.id, pay), "BUSINESS_RULE_VIOLATION");
    await expectAppError(
      issueStatement(op, draft.id, { dueOn: "2020-01-01" }),
      "BUSINESS_RULE_VIOLATION",
    );
    const due = businessDate("Africa/Cairo");
    await issueStatement(op, draft.id, { dueOn: "2099-12-31" });

    await expectAppError(
      recordPayment(op, draft.id, { ...pay, amount: "116" }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      recordPayment(op, draft.id, { ...pay, paidOn: "2099-01-01" }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(recordPayment(op, draft.id, { ...pay, amount: "0" }), "VALIDATION_FAILED");
    const first = await recordPayment(op, draft.id, pay);
    let view = (await myBilling(other)).statements[0];
    expect(view.position).toEqual({
      paid: "50.00",
      credited: "0.00",
      balance: "65.00",
      status: "PART_PAID",
      overdue: false,
    });
    expect(view.dueOn?.toISOString().slice(0, 10)).toBe("2099-12-31");
    expect(view.payments[0]).not.toHaveProperty("recordedBy");
    // Each organization sees only its own payments.
    expect((await myBilling(ctx)).statements.every((s) => s.payments.length === 0)).toBe(true);

    await expectAppError(voidPayment(op, first.id, { reason: "" }), "VALIDATION_FAILED");
    await voidPayment(op, first.id, { reason: "Wrong statement" });
    await expectAppError(voidPayment(op, first.id, { reason: "Again" }), "BUSINESS_RULE_VIOLATION");
    await recordPayment(op, draft.id, { ...pay, amount: "115", paidOn: due, method: "CARD" });
    view = (await myBilling(other)).statements[0];
    expect(view.position).toMatchObject({ paid: "115.00", balance: "0.00", status: "PAID" });
    expect(view.payments.map((p) => p.voidReason)).toEqual(["Wrong statement", null]);
    await expectAppError(
      recordPayment(op, draft.id, { ...pay, amount: "1" }),
      "BUSINESS_RULE_VIOLATION",
    );

    // The database keeps payments: never removed, never changed but voided once.
    await expect(getDb().billingPayment.delete({ where: { id: first.id } })).rejects.toThrow();
    await expect(
      getDb().billingPayment.update({ where: { id: first.id }, data: { amount: "1" } }),
    ).rejects.toThrow();
    // The organization's settings managers were told (ADR-167).
    const notes = await getDb().notification.findMany({
      where: { organizationId: other.organizationId, kind: { startsWith: "STATEMENT_" } },
      orderBy: { createdAt: "asc" },
    });
    expect(notes.map((n) => [n.kind, (n.params as { voided?: number }).voided ?? null])).toEqual([
      ["STATEMENT_ISSUED", null],
      ["STATEMENT_PAYMENT", 0],
      ["STATEMENT_PAYMENT", 1],
      ["STATEMENT_PAYMENT", 0],
    ]);
    expect(notes[0].params).toMatchObject({ month: m, total: "115.00", due: "2099-12-31" });
    expect(notes.every((n) => n.link === "/settings/usage")).toBe(true);
    await assignPlan(op, other.organizationId, null);
  });

  it("reminds of an unpaid statement after its due date, once a week (ADR-167)", async () => {
    const m = "2026-03";
    await generateStatements(op, m);
    const s = (await listStatements(op, m)).find((x) => x.organizationId === ctx.organizationId)!;
    await issueStatement(op, s.id, { dueOn: "2099-06-30" });
    const overdue = () =>
      getDb().notification.count({
        where: { organizationId: ctx.organizationId, kind: "STATEMENT_OVERDUE", entityId: s.id },
      });
    await remindOverdueStatements(new Date("2099-06-30T12:00:00Z"));
    expect(await overdue()).toBe(0);
    await remindOverdueStatements(new Date("2099-07-01T12:00:00Z"));
    await remindOverdueStatements(new Date("2099-07-05T12:00:00Z"));
    expect(await overdue()).toBe(1);
    await remindOverdueStatements(new Date("2099-07-08T12:00:00Z"));
    expect(await overdue()).toBe(2);
    // Paid: no more reminders.
    await recordPayment(op, s.id, {
      amount: s.total.toString(),
      paidOn: businessDate(ctx.timeZone),
      method: "BANK_TRANSFER",
    });
    await remindOverdueStatements(new Date("2099-07-20T12:00:00Z"));
    expect(await overdue()).toBe(2);
  });

  it("gives credit notes on issued statements, up to what is still due (ADR-168)", async () => {
    const plan = await savePlan(op, {
      code: `${code}C`,
      name: "Credited",
      currency: "SAR",
      monthlyFee: "200",
    });
    await assignPlan(op, other.organizationId, plan.id);
    await setOrganizationTax(op, other.organizationId, { label: "VAT 15%", percent: "15" });
    const m = "2026-04";
    await generateStatements(op, m);
    const s = (await listStatements(op, m)).find((x) => x.organizationId === other.organizationId)!;
    expect(s.total.toString()).toBe("230");
    const credit = { amount: "23", reason: "Outage on 12 April" };
    await expectAppError(giveCreditNote(op, s.id, credit), "BUSINESS_RULE_VIOLATION");
    await issueStatement(op, s.id);
    await expectAppError(giveCreditNote(op, s.id, { ...credit, reason: "" }), "VALIDATION_FAILED");
    const note = await giveCreditNote(op, s.id, credit);
    expect(note.number).toMatch(/^CN-\d{4}-\d{4}$/);
    expect([note.amount.toString(), note.taxAmount.toString(), note.issuedBy]).toEqual([
      "23",
      "3",
      op.email,
    ]);
    await recordPayment(op, s.id, {
      amount: "200",
      paidOn: businessDate(other.timeZone),
      method: "BANK_TRANSFER",
    });
    // Never more than is still due: 230 − 23 − 200 = 7.
    await expectAppError(
      giveCreditNote(op, s.id, { ...credit, amount: "8" }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      recordPayment(op, s.id, {
        amount: "8",
        paidOn: businessDate(other.timeZone),
        method: "CASH",
      }),
      "BUSINESS_RULE_VIOLATION",
    );
    const second = await giveCreditNote(op, s.id, { amount: "7", reason: "Goodwill" });
    expect(Number(second.number.split("-")[2])).toBe(Number(note.number.split("-")[2]) + 1);
    const view = (await myBilling(other)).statements.find((x) => x.id === s.id)!;
    expect(view.position).toMatchObject({
      paid: "200.00",
      credited: "30.00",
      balance: "0.00",
      status: "PAID",
    });
    expect(view.creditNotes.map((c) => c.reason)).toEqual(["Outage on 12 April", "Goodwill"]);
    expect(view.creditNotes[0]).not.toHaveProperty("issuedBy");
    expect(
      await getDb().notification.count({
        where: { organizationId: other.organizationId, kind: "STATEMENT_CREDIT" },
      }),
    ).toBeGreaterThanOrEqual(2);
    // Fixed once made.
    await expect(
      getDb().billingCreditNote.update({ where: { id: note.id }, data: { reason: "x" } }),
    ).rejects.toThrow();
    await expect(getDb().billingCreditNote.delete({ where: { id: note.id } })).rejects.toThrow();
    await assignPlan(op, other.organizationId, null);
  });

  it("issues each statement as a numbered invoice with the seller and buyer as they were (ADR-169)", async () => {
    const plan = await savePlan(op, {
      code: `${code}I`,
      name: "Invoiced",
      currency: "SAR",
      monthlyFee: "100",
    });
    await assignPlan(op, other.organizationId, plan.id);
    await setOrganizationTax(op, other.organizationId, { label: "VAT 15%", percent: "15" });
    await generateStatements(op, "2026-05");
    await generateStatements(op, "2026-06");
    const [may, june] = await Promise.all(
      ["2026-05", "2026-06"].map(async (m) =>
        (await listStatements(op, m)).find((x) => x.organizationId === other.organizationId)!,
      ),
    );
    await issueStatement(op, may.id);
    await issueStatement(op, june.id);
    const a = await statementForPrint(op, may.id);
    const b = await statementForPrint(op, june.id);
    expect(a.invoiceNumber).toMatch(/^INV-\d{4}-\d{5}$/);
    expect(Number(b.invoiceNumber!.split("-")[2])).toBe(Number(a.invoiceNumber!.split("-")[2]) + 1);
    expect(a.seller).toEqual({
      name: "Food Ambassador Platform Co",
      lines: ["1 King Fahd Rd", "Riyadh 12211"],
      vatNumber: "300000000000003",
      crNumber: "1010101010",
    });
    expect((a.buyer as { name: string }).name).toBeTruthy();
    // Later seller changes do not touch issued invoices.
    await saveBillingProfile(op, { legalName: "Renamed Co" });
    expect(((await statementForPrint(op, may.id)).seller as { name: string }).name).toBe(
      "Food Ambassador Platform Co",
    );
    // A draft is no invoice.
    await generateStatements(op, "2026-07");
    const july = (await listStatements(op, "2026-07")).find(
      (x) => x.organizationId === other.organizationId,
    )!;
    await expectAppError(statementForPrint(op, july.id), "NOT_FOUND");

    // The organization reads its own, settings managers only.
    expect((await myStatementForPrint(other, may.id)).invoiceNumber).toBe(a.invoiceNumber);
    await expectAppError(myStatementForPrint(ctx, may.id), "NOT_FOUND");
    const cook = (await addMember(other, "kitchen", {}, "billing-invoice-cook")).ctx;
    await expectAppError(myStatementForPrint(cook, may.id), "FORBIDDEN");

    // The PDFs render, titled a tax invoice (seller VAT number and tax on the statement).
    const tr = (k: string, v?: Record<string, string | number>) =>
      v ? `${k} ${JSON.stringify(v)}` : k;
    const f = {
      money: (v: { toString(): string }, c: string) => `${v.toString()} ${c}`,
      price: (v: { toString(): string }) => v.toString(),
      quantity: (v: { toString(): string }) => v.toString(),
      date: (d: Date) => d.toISOString().slice(0, 10),
    };
    const content = invoicePdf({ ...a, creditNotes: [] }, tr, tr, f);
    expect(content.title).toBe("taxInvoice");
    expect(content.totals.map(([k, v]) => [k, v])).toEqual([
      ["net", "100 SAR"],
      ["VAT 15%", "15 SAR"],
      ["total", "115 SAR"],
    ]);
    const pdf = await renderPdf(content);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    const note = await giveCreditNote(op, may.id, { amount: "11.5", reason: "Downtime" });
    const cn = await myCreditNoteForPrint(other, note.id);
    expect((await creditNoteForPrint(op, note.id)).statement.invoiceNumber).toBe(a.invoiceNumber);
    const cnContent = creditNotePdf(cn, cn.statement, tr, f);
    expect(cnContent.rows).toEqual([["Downtime", "10.00", "1.5", "11.5"]]);
    expect(Buffer.from((await renderPdf(cnContent)).slice(0, 5)).toString()).toBe("%PDF-");
    await assignPlan(op, other.organizationId, null);
  });

  it("warns settings managers once at 80 % and once at the limit", async () => {
    await saveUsageLimits(ctx, { mcpCallsPerDay: "10" });
    await recordUsage(ctx.organizationId, "mcp.calls", 8, "list_sites");
    await warnUsageLimits();
    await warnUsageLimits(); // once per period
    const count = (kind: string) =>
      getDb().notification.count({ where: { organizationId: ctx.organizationId, kind } });
    expect(await count("USAGE_LIMIT_NEAR")).toBe(1);
    expect(await count("USAGE_LIMIT_REACHED")).toBe(0);
    await recordUsage(ctx.organizationId, "mcp.calls", 2, "list_sites");
    await warnUsageLimits();
    expect(await count("USAGE_LIMIT_REACHED")).toBe(1);
  });
});
