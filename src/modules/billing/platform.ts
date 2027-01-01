import "server-only";
import { AGENT_KINDS } from "@/modules/agents/rules";
import {
  dependencyProblems,
  isSwitchableModule,
  moduleEntry,
  MODULES,
} from "@/modules/features/registry";
import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import { businessDate } from "@/modules/inventory/rules";
import { USAGE_METRICS, type UsageMetric } from "@/modules/usage/rules";
import { getCurrentUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { withSystemTx, type Tx } from "@/server/db/transactions";
import { getEnv } from "@/server/env";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { logger } from "@/server/logger";
import { notifyCreditNote, notifyStatementIssued, notifyStatementPayment } from "./service";
import {
  computeStatement,
  creditSchema,
  isListedEmail,
  nextNumber,
  paymentSchema,
  profileSchema,
  planSchema,
  statementPosition,
  taxInCredit,
  taxSchema,
  withTax,
  type BillingTax,
  type InvoiceParty,
  type MetricPricing,
} from "./rules";

/**
 * The platform operator's side of billing (DECISIONS.md ADR-147): plans and
 * prices, which plan each organization is on, and monthly statements from
 * metered usage (ADR-146). An operator is a signed-in person whose email is
 * in PLATFORM_ADMIN_EMAILS and who has two-factor sign-in on. Statements are
 * drafts until issued; an issued statement is fixed (database trigger).
 * Tax per organization and payments recorded against issued statements are
 * ADR-166.
 */

export interface PlatformOperator {
  id: string;
  email: string;
}

/** The signed-in operator, or why not (null: not signed in). */
export async function platformOperator(): Promise<
  | { ok: true; operator: PlatformOperator }
  | { ok: false; reason: "NOT_LISTED" | "NO_TWO_FACTOR" }
  | null
> {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!isListedEmail(getEnv().PLATFORM_ADMIN_EMAILS, user.email))
    return { ok: false, reason: "NOT_LISTED" };
  const row = await getDb().user.findUnique({
    where: { id: user.id },
    select: { twoFactorEnabled: true },
  });
  if (!row?.twoFactorEnabled) return { ok: false, reason: "NO_TWO_FACTOR" };
  return { ok: true, operator: { id: user.id, email: user.email } };
}

/** For pages and actions: the operator, or forbidden. Every function below takes its result. */
export async function requireOperator(): Promise<PlatformOperator> {
  const r = await platformOperator();
  if (!r?.ok) throw forbidden();
  return r.operator;
}

const log = (op: PlatformOperator, action: string, fields: Record<string, unknown>) =>
  logger.info(`platform.${action}`, { operator: op.id, ...fields });

/** Tell the organization (ADR-167); a failed notification never undoes the operator's work. */
async function tell(what: string, send: () => Promise<unknown>) {
  try {
    await send();
  } catch (error) {
    logger.warn(`platform.notify_failed`, { what, error: String(error) });
  }
}

// ─── Plans ───

export async function listPlans(op: PlatformOperator) {
  if (!op) throw forbidden();
  return withSystemTx((tx) =>
    tx.billingPlan.findMany({
      orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { code: "asc" }],
      include: { _count: { select: { organizations: true } } },
    }),
  );
}

/** Create or update a plan by code. Changing a plan changes only statements not yet issued. */
export async function savePlan(op: PlatformOperator, raw: unknown) {
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const p = parsed.data;
  const plan = await withSystemTx((tx) =>
    tx.billingPlan.upsert({
      where: { code: p.code },
      create: {
        code: p.code,
        name: p.name,
        currency: p.currency,
        monthlyFee: p.monthlyFee,
        pricing: p.pricing,
      },
      update: {
        name: p.name,
        currency: p.currency,
        monthlyFee: p.monthlyFee,
        pricing: p.pricing,
        archivedAt: null,
      },
    }),
  );
  log(op, "plan_saved", { code: p.code });
  return plan;
}

/**
 * Entitlements (ADR-327): which switchable modules and which agents a plan
 * grants. Stored as what it does not grant, so a plan saved before this
 * grants everything. Refused when a granted function needs a module left out.
 */
export async function savePlanEntitlements(
  op: PlatformOperator,
  planId: string,
  raw: { includedModules?: unknown; includedAgents?: unknown },
) {
  if (!op) throw forbidden();
  const list = (v: unknown) =>
    Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];
  const inModules = new Set(list(raw.includedModules));
  const inAgents = new Set(list(raw.includedAgents));
  const excludedModules = MODULES.filter((m) => isSwitchableModule(m) && !inModules.has(m.key)).map(
    (m) => m.key,
  );
  const excludedAgents = AGENT_KINDS.filter((k) => !inAgents.has(k));
  const problems = dependencyProblems(new Set(excludedModules.map(moduleEntry)));
  if (problems.length)
    throw businessRuleViolation(
      "FEATURE_REQUIRED",
      "A granted function needs a module the plan leaves out",
      {
        pairs: problems.map(([f, r]) => `${f}>${r}`).join(","),
      },
    );
  await withSystemTx(async (tx) => {
    const plan = await tx.billingPlan.findUnique({ where: { id: planId }, select: { id: true } });
    if (!plan) throw notFound("Plan");
    await tx.billingPlan.update({
      where: { id: planId },
      data: { excludedModules, excludedAgents },
    });
  });
  log(op, "plan_entitlements_saved", { planId, excludedModules, excludedAgents });
}

export async function archivePlan(op: PlatformOperator, planId: string) {
  await withSystemTx(async (tx) => {
    const plan = await tx.billingPlan.findUnique({
      where: { id: planId },
      include: { _count: { select: { organizations: true } } },
    });
    if (!plan) throw notFound("Plan");
    if (plan._count.organizations > 0)
      throw businessRuleViolation("PLAN_IN_USE", "Move its organizations to another plan first");
    await tx.billingPlan.update({ where: { id: planId }, data: { archivedAt: new Date() } });
  });
  log(op, "plan_archived", { planId });
}

// ─── Organizations ───

export async function listBillingOrganizations(op: PlatformOperator) {
  if (!op) throw forbidden();
  return withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE" },
      select: {
        id: true,
        name: true,
        slug: true,
        billingPlanSince: true,
        billingTaxLabel: true,
        billingTaxPercent: true,
        billingPlan: { select: { id: true, code: true, name: true } },
      },
      orderBy: { name: "asc" },
    }),
  );
}

/** Put an organization on a plan (or none) from today. */
export async function assignPlan(
  op: PlatformOperator,
  organizationId: string,
  planId: string | null,
) {
  await withSystemTx(async (tx) => {
    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, timeZone: true },
    });
    if (!org) throw notFound("Organization");
    if (planId) {
      const plan = await tx.billingPlan.findUnique({ where: { id: planId } });
      if (!plan || plan.archivedAt) throw notFound("Plan");
    }
    await tx.organization.update({
      where: { id: org.id },
      data: planId
        ? {
            billingPlanId: planId,
            billingPlanSince: new Date(`${businessDate(org.timeZone)}T00:00:00Z`),
          }
        : { billingPlanId: null, billingPlanSince: null },
    });
  });
  log(op, "plan_assigned", { organizationId, planId });
}

/**
 * The tax on an organization's statements (ADR-166), as the operator enters
 * it; empty label and percent for none. Drafts follow it when refreshed;
 * issued statements keep theirs.
 */
export async function setOrganizationTax(
  op: PlatformOperator,
  organizationId: string,
  raw: unknown,
) {
  const parsed = taxSchema.safeParse(raw ?? {});
  if (!parsed.success) throw validationFailed(parsed.error);
  const tax = parsed.data;
  await withSystemTx(async (tx) => {
    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!org) throw notFound("Organization");
    await tx.organization.update({
      where: { id: org.id },
      data: { billingTaxLabel: tax?.label ?? null, billingTaxPercent: tax?.percent ?? null },
    });
  });
  log(op, "tax_set", { organizationId, tax });
  return tax;
}

// ─── Statements ───

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

async function usedInMonth(organizationId: string, month: string) {
  const [y, m] = month.split("-").map(Number);
  const to = new Date(Date.UTC(y, m, 0));
  const rows = await withSystemTx((tx) =>
    tx.usageDaily.groupBy({
      by: ["metric"],
      where: {
        organizationId,
        day: { gte: new Date(`${month}-01T00:00:00Z`), lte: to },
      },
      _sum: { quantity: true },
    }),
  );
  return Object.fromEntries(
    rows
      .filter((r) => (USAGE_METRICS as readonly string[]).includes(r.metric))
      .map((r) => [r.metric, Number(r._sum.quantity ?? 0)]),
  ) as Partial<Record<UsageMetric, number>>;
}

/**
 * (Re)make the month's draft statement for every organization on a plan.
 * Issued statements are left as they are.
 */
export async function generateStatements(op: PlatformOperator, rawMonth: string) {
  return generateStatementsFor(rawMonth, op);
}

export async function generateStatementsFor(rawMonth: string, op: PlatformOperator | null) {
  const month = monthSchema.safeParse(rawMonth);
  if (!month.success) throw businessRuleViolation("INVALID_MONTH", "Choose a month (YYYY-MM)");
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({
      where: { status: "ACTIVE", billingPlanId: { not: null } },
      select: { id: true, billingPlan: true, billingTaxLabel: true, billingTaxPercent: true },
    }),
  );
  let made = 0;
  for (const o of orgs) {
    const plan = o.billingPlan!;
    const pricing = (plan.pricing ?? {}) as Partial<Record<UsageMetric, MetricPricing>>;
    const statement = computeStatement(
      { monthlyFee: new Decimal(plan.monthlyFee.toString()).toFixed(4), pricing },
      await usedInMonth(o.id, month.data),
    );
    const snapshot = {
      code: plan.code,
      name: plan.name,
      currency: plan.currency,
      monthlyFee: new Decimal(plan.monthlyFee.toString()).toFixed(2),
      pricing,
    };
    const tax: BillingTax =
      o.billingTaxLabel && o.billingTaxPercent
        ? { label: o.billingTaxLabel, percent: o.billingTaxPercent.toString() }
        : null;
    const totals = withTax(statement.total, tax);
    const done = await withSystemTx(async (tx) => {
      const existing = await tx.billingStatement.findUnique({
        where: { organizationId_month: { organizationId: o.id, month: month.data } },
      });
      if (existing?.status === "ISSUED") return false;
      const data = {
        currency: plan.currency,
        plan: snapshot,
        lines: statement.lines as unknown as object[],
        ...totals,
        generatedAt: new Date(),
      };
      if (existing) await tx.billingStatement.update({ where: { id: existing.id }, data });
      else
        await tx.billingStatement.create({
          data: { organizationId: o.id, month: month.data, ...data },
        });
      return true;
    });
    if (done) made += 1;
  }
  if (op) log(op, "statements_generated", { month: month.data, made });
  return { month: month.data, made };
}

export async function listStatements(op: PlatformOperator, rawMonth: string) {
  if (!op) throw forbidden();
  const month = monthSchema.safeParse(rawMonth);
  if (!month.success) return [];
  return withSystemTx((tx) =>
    tx.billingStatement.findMany({
      where: { month: month.data },
      include: {
        organization: { select: { name: true, slug: true, timeZone: true } },
        payments: { orderBy: { createdAt: "asc" } },
        creditNotes: { orderBy: { issuedAt: "asc" } },
      },
      orderBy: { organization: { name: "asc" } },
    }),
  ).then((rows) =>
    rows.map((s) => ({
      ...s,
      position:
        s.status === "ISSUED" ? statementPosition(s, businessDate(s.organization.timeZone)) : null,
    })),
  );
}

const dueSchema = z.object({ dueOn: z.union([z.iso.date(), z.literal("")]).optional() });

/**
 * Issue a statement: from then on it is fixed. A due date, if given, is on
 * or after the organization's today (ADR-166).
 */
export async function issueStatement(op: PlatformOperator, statementId: string, raw: unknown = {}) {
  const parsed = dueSchema.safeParse(raw ?? {});
  if (!parsed.success) throw validationFailed(parsed.error);
  const dueOn = parsed.data.dueOn || null;
  await withSystemTx(async (tx) => {
    const s = await tx.billingStatement.findUnique({
      where: { id: statementId },
      include: { organization: { select: { timeZone: true } } },
    });
    if (!s) throw notFound("Statement");
    if (s.status === "ISSUED") throw businessRuleViolation("STATEMENT_ISSUED", "Already issued");
    if (dueOn && dueOn < businessDate(s.organization.timeZone))
      throw businessRuleViolation("DUE_DATE_PAST", "The due date cannot be in the past", {
        field: "dueOn",
      });
    // An issued statement is an invoice from the platform (ADR-169).
    const profile = await tx.platformBillingProfile.findUnique({ where: { id: 1 } });
    if (!profile)
      throw businessRuleViolation(
        "SELLER_DETAILS_MISSING",
        "Enter the platform's seller details before issuing",
      );
    const seller: InvoiceParty = {
      name: profile.legalName,
      lines: profile.address
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      vatNumber: profile.vatNumber,
      crNumber: profile.crNumber,
    };
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('billing_invoice_numbers'))`;
    const year = new Date().getUTCFullYear();
    const last = await tx.billingStatement.findFirst({
      where: { invoiceNumber: { startsWith: `INV-${year}-` } },
      orderBy: { invoiceNumber: "desc" },
      select: { invoiceNumber: true },
    });
    await tx.billingStatement.update({
      where: { id: s.id },
      data: {
        status: "ISSUED",
        issuedAt: new Date(),
        issuedBy: op.email,
        dueOn: dueOn ? new Date(`${dueOn}T00:00:00Z`) : null,
        invoiceNumber: nextNumber("INV", year, last?.invoiceNumber ?? null, 5),
        seller: seller as unknown as object,
        buyer: (await buyerInTx(tx, s.organizationId)) as unknown as object,
      },
    });
  });
  log(op, "statement_issued", { statementId, dueOn });
  await tell("statement_issued", () => notifyStatementIssued(statementId));
}

// ─── Payments (ADR-166) ───

/**
 * Record a payment the operator received against an issued statement: never
 * more than the balance, never dated after the organization's today.
 */
export async function recordPayment(op: PlatformOperator, statementId: string, raw: unknown) {
  const parsed = paymentSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const p = parsed.data;
  const payment = await withSystemTx(async (tx) => {
    // One payment at a time per statement, so two cannot pass the balance together.
    await tx.$queryRaw`SELECT 1 FROM "billing_statements" WHERE "id" = ${statementId}::uuid FOR UPDATE`;
    const s = await tx.billingStatement.findUnique({
      where: { id: statementId },
      include: {
        organization: { select: { timeZone: true } },
        payments: true,
        creditNotes: true,
      },
    });
    if (!s) throw notFound("Statement");
    if (s.status !== "ISSUED")
      throw businessRuleViolation("STATEMENT_NOT_ISSUED", "Issue the statement first");
    const today = businessDate(s.organization.timeZone);
    if (p.paidOn > today)
      throw businessRuleViolation("PAID_IN_FUTURE", "The payment date cannot be in the future", {
        field: "paidOn",
      });
    const { balance } = statementPosition(s, today);
    if (new Decimal(p.amount).gt(balance))
      throw businessRuleViolation("PAYMENT_ABOVE_BALANCE", `At most ${balance} is still due`, {
        field: "amount",
      });
    return tx.billingPayment.create({
      data: {
        organizationId: s.organizationId,
        statementId: s.id,
        amount: p.amount,
        paidOn: new Date(`${p.paidOn}T00:00:00Z`),
        method: p.method,
        reference: p.reference || null,
        recordedBy: op.email,
      },
    });
  });
  log(op, "payment_recorded", { statementId, paymentId: payment.id, amount: p.amount });
  await tell("payment_recorded", () => notifyStatementPayment(payment.id));
  return payment;
}

const voidSchema = z.object({ reason: z.string().trim().min(1, { error: "required" }).max(300) });

/** Void a payment recorded by mistake, with the reason; it stays on record. */
export async function voidPayment(op: PlatformOperator, paymentId: string, raw: unknown) {
  const parsed = voidSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withSystemTx(async (tx) => {
    const r = await tx.billingPayment.updateMany({
      where: { id: paymentId, voidedAt: null },
      data: { voidedAt: new Date(), voidedBy: op.email, voidReason: parsed.data.reason },
    });
    if (r.count === 0) {
      const exists = await tx.billingPayment.findUnique({ where: { id: paymentId } });
      if (!exists) throw notFound("Payment");
      throw businessRuleViolation("PAYMENT_VOIDED", "This payment is already voided");
    }
  });
  log(op, "payment_voided", { paymentId });
  await tell("payment_voided", () => notifyStatementPayment(paymentId));
}

// ─── Credit notes (ADR-168) ───

/**
 * Give a credit note on an issued statement, tax included at the
 * statement's percent: never more than is still due (no refunds), with the
 * reason. Numbered CN-YYYY-NNNN across the platform; fixed once made.
 */
export async function giveCreditNote(op: PlatformOperator, statementId: string, raw: unknown) {
  const parsed = creditSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const c = parsed.data;
  const note = await withSystemTx(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "billing_statements" WHERE "id" = ${statementId}::uuid FOR UPDATE`;
    const s = await tx.billingStatement.findUnique({
      where: { id: statementId },
      include: {
        organization: { select: { timeZone: true } },
        payments: true,
        creditNotes: true,
      },
    });
    if (!s) throw notFound("Statement");
    if (s.status !== "ISSUED")
      throw businessRuleViolation("STATEMENT_NOT_ISSUED", "Issue the statement first");
    const { balance } = statementPosition(s, businessDate(s.organization.timeZone));
    if (new Decimal(c.amount).gt(balance))
      throw businessRuleViolation("CREDIT_ABOVE_BALANCE", `At most ${balance} is still due`, {
        field: "amount",
      });
    // One number at a time.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('billing_credit_notes'))`;
    const year = new Date().getUTCFullYear();
    const last = await tx.billingCreditNote.findFirst({
      where: { number: { startsWith: `CN-${year}-` } },
      orderBy: { number: "desc" },
      select: { number: true },
    });
    return tx.billingCreditNote.create({
      data: {
        organizationId: s.organizationId,
        statementId: s.id,
        number: nextNumber("CN", year, last?.number ?? null, 4),
        amount: c.amount,
        taxAmount: taxInCredit(c.amount, s.taxPercent?.toString() ?? null),
        reason: c.reason,
        issuedBy: op.email,
      },
    });
  });
  log(op, "credit_note_given", { statementId, number: note.number, amount: c.amount });
  await tell("credit_note_given", () => notifyCreditNote(note.id));
  return note;
}

// ─── Invoices (ADR-169) ───

/** The platform's seller details, or null before they are entered. */
export async function getBillingProfile(op: PlatformOperator) {
  if (!op) throw forbidden();
  return withSystemTx((tx) => tx.platformBillingProfile.findUnique({ where: { id: 1 } }));
}

/** Save the platform's seller details; invoices already issued keep theirs. */
export async function saveBillingProfile(op: PlatformOperator, raw: unknown) {
  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const p = parsed.data;
  await withSystemTx((tx) =>
    tx.platformBillingProfile.upsert({
      where: { id: 1 },
      create: { id: 1, ...p, updatedBy: op.email },
      update: { ...p, updatedBy: op.email },
    }),
  );
  log(op, "billing_profile_saved", {});
}

/**
 * The organization as buyer: its default company's e-invoicing seller name,
 * national address, VAT and CR numbers when set (ADR-082/085), else its name.
 */
async function buyerInTx(tx: Tx, organizationId: string): Promise<InvoiceParty> {
  const org = await tx.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { name: true },
  });
  const company = await tx.company.findFirst({
    where: { organizationId, isDefault: true },
    select: { id: true, legalName: true, vatRegistered: true, vatNumber: true, crNumber: true },
  });
  const z = company
    ? await tx.zatcaSettings.findUnique({
        where: { organizationId_companyId: { organizationId, companyId: company.id } },
      })
    : null;
  return {
    name: z?.legalName ?? company?.legalName ?? org.name,
    lines: z ? [`${z.building} ${z.street}, ${z.district}`, `${z.city} ${z.postalCode}`] : [],
    vatNumber: company?.vatRegistered ? company.vatNumber : null,
    crNumber: z?.crNumber ?? company?.crNumber ?? null,
  };
}

/** An issued statement with its invoice details, for the operator's PDF. */
export async function statementForPrint(op: PlatformOperator, statementId: string) {
  if (!op) throw forbidden();
  const s = await withSystemTx((tx) =>
    tx.billingStatement.findUnique({
      where: { id: statementId },
      include: { creditNotes: { orderBy: { issuedAt: "asc" } } },
    }),
  );
  if (!s || !s.invoiceNumber) throw notFound("Invoice");
  return s;
}

/** A credit note with its statement, for the operator's PDF. */
export async function creditNoteForPrint(op: PlatformOperator, creditNoteId: string) {
  if (!op) throw forbidden();
  const c = await withSystemTx((tx) =>
    tx.billingCreditNote.findUnique({
      where: { id: creditNoteId },
      include: { statement: true },
    }),
  );
  if (!c || !c.statement.invoiceNumber) throw notFound("Credit note");
  return c;
}
