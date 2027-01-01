import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { ActionForm, CheckboxGroup, SelectField, TextField } from "@/components/forms/fields";
import { AGENT_KINDS } from "@/modules/agents/rules";
import { isSwitchableModule, MODULES } from "@/modules/features/registry";
import { Badge, Card, EmptyState, Table, Td, Th } from "@/components/ui/primitives";
import {
  getBillingProfile,
  listBillingOrganizations,
  listPlans,
  listStatements,
  platformOperator,
} from "@/modules/billing/platform";
import { PAYMENT_METHODS, type MetricPricing, type StatementLine } from "@/modules/billing/rules";
import { USAGE_METRICS } from "@/modules/usage/rules";
import {
  archivePlanAction,
  assignPlanAction,
  generateStatementsAction,
  issueStatementAction,
  giveCreditAction,
  recordPaymentAction,
  savePlanAction,
  savePlanEntitlementsAction,
  saveSellerAction,
  setTaxAction,
  voidPaymentAction,
} from "./actions";

export const dynamic = "force-dynamic";

const lastMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};

/**
 * The platform operator's console (ADR-147): plans and prices entered here
 * (none is preset), the plan of each organization, and monthly statements
 * from metered usage, issued once checked. Tax per organization and the
 * payments received are entered here too (ADR-166).
 */
export default async function PlatformPage({ searchParams }: PageProps<"/platform">) {
  const sp = await searchParams;
  const who = await platformOperator();
  if (!who) redirect("/sign-in?next=/platform");
  const t = await getTranslations("platform");
  const [tf, ta] = await Promise.all([getTranslations("features"), getTranslations("agents")]);
  const switchable = MODULES.filter(isSwitchableModule);
  if (!who.ok) {
    if (who.reason === "NOT_LISTED") notFound();
    return (
      <main className="mx-auto w-full max-w-xl space-y-4 p-6">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p role="alert" className="text-danger">
          {t("needsTwoFactor")}
        </p>
        <Link href="/account/security" className="text-primary hover:underline">
          {t("toSecurity")}
        </Link>
      </main>
    );
  }
  const month =
    typeof sp.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month)
      ? sp.month
      : lastMonth();
  const [format, plans, orgs, statements, seller] = await Promise.all([
    getFormatter(),
    listPlans(who.operator),
    listBillingOrganizations(who.operator),
    listStatements(who.operator, month),
    getBillingProfile(who.operator),
  ]);
  const active = plans.filter((p) => !p.archivedAt);
  const metric = (m: string) => t(`metrics.${m.replace(".", "_") as "agent_runs"}`);
  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm">
          <Link href="/platform/control" className="text-primary hover:underline">
            {t("toControlCenter")}
          </Link>
        </p>
        <p className="text-muted text-sm">{t("intro", { email: who.operator.email })}</p>
      </header>

      <Card title={t("sellerTitle")}>
        <ActionForm
          action={saveSellerAction}
          submitLabel={t("saveSeller")}
          pendingLabel={t("saving")}
        >
          <p className="text-muted text-xs">{t("sellerHint")}</p>
          {seller ? null : (
            <p role="alert" className="text-danger text-sm">
              {t("sellerMissing")}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              name="legalName"
              label={t("legalName")}
              defaultValue={seller?.legalName ?? ""}
              required
            />
            <TextField
              name="vatNumber"
              label={t("vatNumber")}
              defaultValue={seller?.vatNumber ?? ""}
              dir="ltr"
            />
            <TextField
              name="crNumber"
              label={t("crNumber")}
              defaultValue={seller?.crNumber ?? ""}
              dir="ltr"
            />
          </div>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t("address")}</span>
            <textarea
              name="address"
              maxLength={500}
              rows={3}
              defaultValue={seller?.address ?? ""}
              className="border-border bg-surface w-full rounded-lg border p-2"
            />
          </label>
        </ActionForm>
      </Card>

      <Card title={t("plansTitle")}>
        {plans.length === 0 ? (
          <EmptyState title={t("noPlans")} />
        ) : (
          <Table label={t("plansTitle")}>
            <thead>
              <tr>
                <Th>{t("code")}</Th>
                <Th>{t("name")}</Th>
                <Th>{t("monthlyFee")}</Th>
                <Th>{t("pricing")}</Th>
                <Th>{t("organizations")}</Th>
                <Th>{t("entitlements")}</Th>
                <Th />
              </tr>
            </thead>
            <tbody data-testid="plans">
              {plans.map((p) => {
                const pricing = p.pricing as Partial<Record<string, MetricPricing>>;
                return (
                  <tr key={p.id}>
                    <Td className="ltr-value font-mono text-xs">{p.code}</Td>
                    <Td>
                      {p.name} {p.archivedAt ? <Badge tone="muted">{t("archived")}</Badge> : null}
                    </Td>
                    <Td className="ltr-value tabular-nums">
                      {p.monthlyFee.toString()} {p.currency}
                    </Td>
                    <Td className="text-xs">
                      {Object.entries(pricing).map(([m, x]) =>
                        x ? (
                          <div key={m}>
                            {metric(m)}:{" "}
                            <span className="ltr-value">
                              {t("priceLine", {
                                included: x.included,
                                price: x.unitPrice,
                                per: x.per,
                              })}
                            </span>
                          </div>
                        ) : null,
                      )}
                    </Td>
                    <Td className="tabular-nums">{p._count.organizations}</Td>
                    <Td className="text-xs">
                      {/* Entitlements (ADR-327): what the plan grants. */}
                      <details data-testid={`entitlements-${p.code}`}>
                        <summary className="text-primary cursor-pointer">
                          {p.excludedModules.length || p.excludedAgents.length
                            ? t("grantsSome", {
                                modules: switchable.length - p.excludedModules.length,
                                agents: AGENT_KINDS.length - p.excludedAgents.length,
                              })
                            : t("grantsAll")}
                        </summary>
                        <div className="mt-2 w-80">
                          <ActionForm
                            action={savePlanEntitlementsAction.bind(null, p.id)}
                            submitLabel={t("saveEntitlements")}
                            pendingLabel={t("saving")}
                          >
                            <CheckboxGroup
                              name="includedModules"
                              legend={t("includedModules")}
                              options={switchable.map((m) => ({
                                value: m.key,
                                label: tf(`modules.${m.key}` as "modules.pos"),
                              }))}
                              defaultValues={switchable
                                .filter((m) => !p.excludedModules.includes(m.key))
                                .map((m) => m.key)}
                            />
                            <CheckboxGroup
                              name="includedAgents"
                              legend={t("includedAgents")}
                              options={AGENT_KINDS.map((k) => ({
                                value: k,
                                label: ta(`kinds.${k}.name`),
                              }))}
                              defaultValues={AGENT_KINDS.filter(
                                (k) => !p.excludedAgents.includes(k),
                              )}
                            />
                          </ActionForm>
                        </div>
                      </details>
                    </Td>
                    <Td>
                      {!p.archivedAt && p._count.organizations === 0 ? (
                        <ConfirmActionButton
                          action={archivePlanAction.bind(null, p.id)}
                          label={t("archive")}
                          variant="secondary"
                        />
                      ) : null}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <h3 className="mt-6 mb-2 font-medium">{t("planForm")}</h3>
        <ActionForm action={savePlanAction} submitLabel={t("savePlan")} pendingLabel={t("saving")}>
          <p className="text-muted text-xs">{t("planHint")}</p>
          <div className="grid gap-4 sm:grid-cols-4">
            <TextField name="code" label={t("code")} required dir="ltr" />
            <TextField name="name" label={t("name")} required />
            <TextField name="currency" label={t("currency")} required dir="ltr" />
            <TextField
              name="monthlyFee"
              label={t("monthlyFee")}
              required
              inputMode="decimal"
              dir="ltr"
            />
          </div>
          <div className="space-y-2">
            {USAGE_METRICS.map((m) => {
              const f = m.replace(".", "_");
              return (
                <fieldset key={m} className="grid gap-3 sm:grid-cols-4">
                  <legend className="text-sm font-medium sm:col-span-4">{metric(m)}</legend>
                  <TextField
                    name={`included_${f}`}
                    label={t("included")}
                    inputMode="numeric"
                    dir="ltr"
                  />
                  <TextField
                    name={`price_${f}`}
                    label={t("unitPrice")}
                    inputMode="decimal"
                    dir="ltr"
                  />
                  <SelectField
                    name={`per_${f}`}
                    label={t("per")}
                    options={[
                      { value: "1", label: "1" },
                      { value: "1000", label: "1,000" },
                      { value: "1000000", label: "1,000,000" },
                    ]}
                    defaultValue={m.startsWith("ai.") ? "1000000" : "1"}
                  />
                </fieldset>
              );
            })}
          </div>
        </ActionForm>
      </Card>

      <Card title={t("orgsTitle")}>
        <Table label={t("orgsTitle")}>
          <thead>
            <tr>
              <Th>{t("organization")}</Th>
              <Th>{t("plan")}</Th>
              <Th>{t("tax")}</Th>
            </tr>
          </thead>
          <tbody data-testid="billing-orgs">
            {orgs.map((o) => (
              <tr key={o.id}>
                <Td>
                  {o.name} <span className="ltr-value text-muted font-mono text-xs">{o.slug}</span>
                </Td>
                <Td>
                  <ActionForm
                    action={assignPlanAction.bind(null, o.id)}
                    submitLabel={t("assign")}
                    pendingLabel={t("saving")}
                    submitVariant="secondary"
                    className="flex flex-wrap items-end gap-2"
                  >
                    <SelectField
                      name="planId"
                      label={t("plan")}
                      options={[
                        { value: "", label: t("noPlan") },
                        ...active.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` })),
                      ]}
                      defaultValue={o.billingPlan?.id ?? ""}
                    />
                  </ActionForm>
                </Td>
                <Td>
                  <ActionForm
                    action={setTaxAction.bind(null, o.id)}
                    submitLabel={t("saveTax")}
                    pendingLabel={t("saving")}
                    submitVariant="secondary"
                    className="flex flex-wrap items-end gap-2"
                  >
                    <TextField
                      name="taxLabel"
                      label={t("taxLabel")}
                      defaultValue={o.billingTaxLabel ?? ""}
                    />
                    <TextField
                      name="taxPercent"
                      label={t("taxPercent")}
                      defaultValue={o.billingTaxPercent?.toString() ?? ""}
                      inputMode="decimal"
                      dir="ltr"
                    />
                  </ActionForm>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card title={t("statementsTitle", { month })}>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <form className="flex items-end gap-2">
            <TextField name="month" label={t("month")} defaultValue={month} dir="ltr" />
            <button type="submit" className="text-primary hover:underline">
              {t("show")}
            </button>
          </form>
          <ActionForm
            action={generateStatementsAction.bind(null, month)}
            submitLabel={t("generate")}
            pendingLabel={t("saving")}
            submitVariant="secondary"
          >
            <span />
          </ActionForm>
        </div>
        {statements.length === 0 ? (
          <EmptyState title={t("noStatements")} />
        ) : (
          <div className="space-y-4" data-testid="statements">
            {statements.map((s) => (
              <div key={s.id} className="border-border rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {s.organization.name} ·{" "}
                    <span className="ltr-value tabular-nums">
                      {s.total.toString()} {s.currency}
                    </span>{" "}
                    <Badge tone={s.status === "ISSUED" ? "success" : "warning"}>
                      {t(`status.${s.status as "DRAFT"}`)}
                    </Badge>{" "}
                    {s.position ? (
                      <Badge
                        tone={
                          s.position.status === "PAID"
                            ? "success"
                            : s.position.overdue
                              ? "danger"
                              : "warning"
                        }
                      >
                        {s.position.overdue ? t("overdue") : t(`payStatus.${s.position.status}`)}
                      </Badge>
                    ) : null}
                  </span>
                  {s.status === "DRAFT" ? (
                    <ActionForm
                      action={issueStatementAction.bind(null, s.id)}
                      submitLabel={t("issue")}
                      pendingLabel={t("saving")}
                      className="flex flex-wrap items-end gap-2"
                    >
                      <TextField name="dueOn" label={t("dueOn")} type="date" dir="ltr" />
                      <p className="text-muted text-xs">{t("issueHint")}</p>
                    </ActionForm>
                  ) : (
                    <span className="text-muted text-xs">
                      {s.invoiceNumber ? (
                        <a
                          href={`/platform/statements/${s.id}/pdf`}
                          className="text-primary me-2 hover:underline"
                        >
                          <span className="ltr-value">{s.invoiceNumber}</span> · {t("invoicePdf")}
                        </a>
                      ) : null}
                      {t("issuedBy", {
                        who: s.issuedBy ?? "",
                        when: s.issuedAt
                          ? format.dateTime(s.issuedAt, { dateStyle: "medium", timeStyle: "short" })
                          : "",
                      })}
                    </span>
                  )}
                </div>
                <StatementLines
                  lines={s.lines as unknown as StatementLine[]}
                  metric={metric}
                  t={t}
                />
                <p className="ltr-value mt-2 text-sm tabular-nums">
                  {t("subtotalLine", { amount: s.subtotal.toString(), currency: s.currency })}
                  {s.taxLabel
                    ? ` · ${s.taxLabel}: ${s.taxAmount.toString()} ${s.currency}`
                    : ` · ${t("noTax")}`}
                  {` · ${t("totalLine", { amount: s.total.toString(), currency: s.currency })}`}
                </p>
                {s.position ? (
                  <div className="mt-3 space-y-2 text-sm">
                    <p className="ltr-value tabular-nums">
                      {t("paidLine", {
                        paid: s.position.paid,
                        credited: s.position.credited,
                        balance: s.position.balance,
                        currency: s.currency,
                      })}
                      {s.dueOn
                        ? ` · ${t("dueLine", { date: s.dueOn.toISOString().slice(0, 10) })}`
                        : ""}
                    </p>
                    {s.payments.length ? (
                      <ul className="divide-border divide-y" data-testid="payments">
                        {s.payments.map((p) => (
                          <li
                            key={p.id}
                            className="flex flex-wrap items-end justify-between gap-2 py-1"
                          >
                            <span className={p.voidedAt ? "text-muted line-through" : ""}>
                              <span className="ltr-value tabular-nums">
                                {p.paidOn.toISOString().slice(0, 10)} · {p.amount.toString()}{" "}
                                {s.currency}
                              </span>{" "}
                              · {t(`methods.${p.method as "OTHER"}`)}
                              {p.reference ? ` · ${p.reference}` : ""} · {p.recordedBy}
                            </span>
                            {p.voidedAt ? (
                              <span className="text-muted text-xs">
                                {t("voidedBecause", { reason: p.voidReason ?? "" })}
                              </span>
                            ) : (
                              <ActionForm
                                action={voidPaymentAction.bind(null, p.id)}
                                submitLabel={t("voidPayment")}
                                pendingLabel={t("saving")}
                                submitVariant="secondary"
                                className="flex flex-wrap items-end gap-2"
                              >
                                <TextField name="reason" label={t("voidReason")} required />
                              </ActionForm>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {s.creditNotes.length ? (
                      <ul className="divide-border divide-y" data-testid="credit-notes">
                        {s.creditNotes.map((c) => (
                          <li key={c.id} className="py-1">
                            <span className="ltr-value tabular-nums">
                              {c.number} · {c.amount.toString()} {s.currency}
                            </span>{" "}
                            · {c.reason} · {c.issuedBy} ·{" "}
                            <a
                              href={`/platform/credit-notes/${c.id}/pdf`}
                              className="text-primary hover:underline"
                            >
                              {t("creditNotePdf")}
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {s.position.balance !== "0.00" ? (
                      <ActionForm
                        action={giveCreditAction.bind(null, s.id)}
                        submitLabel={t("giveCredit")}
                        pendingLabel={t("saving")}
                        submitVariant="secondary"
                        className="flex flex-wrap items-end gap-2"
                      >
                        <TextField
                          name="amount"
                          label={t("creditAmount")}
                          inputMode="decimal"
                          dir="ltr"
                          required
                        />
                        <TextField name="reason" label={t("creditReason")} required />
                      </ActionForm>
                    ) : null}
                    {s.position.balance !== "0.00" ? (
                      <ActionForm
                        action={recordPaymentAction.bind(null, s.id)}
                        submitLabel={t("recordPayment")}
                        pendingLabel={t("saving")}
                        submitVariant="secondary"
                        className="flex flex-wrap items-end gap-2"
                      >
                        <TextField
                          name="amount"
                          label={t("amount")}
                          defaultValue={s.position.balance}
                          inputMode="decimal"
                          dir="ltr"
                          required
                        />
                        <TextField
                          name="paidOn"
                          label={t("paidOn")}
                          type="date"
                          dir="ltr"
                          required
                        />
                        <SelectField
                          name="method"
                          label={t("method")}
                          options={PAYMENT_METHODS.map((m) => ({
                            value: m,
                            label: t(`methods.${m}`),
                          }))}
                          defaultValue="BANK_TRANSFER"
                        />
                        <TextField name="reference" label={t("reference")} dir="ltr" />
                      </ActionForm>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </main>
  );
}

function StatementLines({
  lines,
  metric,
  t,
}: {
  lines: StatementLine[];
  metric: (m: string) => string;
  t: Awaited<ReturnType<typeof getTranslations<"platform">>>;
}) {
  return (
    <Table label={t("lines")}>
      <thead>
        <tr>
          <Th>{t("item")}</Th>
          <Th>{t("used")}</Th>
          <Th>{t("included")}</Th>
          <Th>{t("billable")}</Th>
          <Th>{t("unitPrice")}</Th>
          <Th>{t("amount")}</Th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}>
            <Td>{l.kind === "FEE" ? t("fee") : metric(l.metric ?? "")}</Td>
            <Td className="tabular-nums">{l.kind === "FEE" ? "" : l.used}</Td>
            <Td className="tabular-nums">{l.kind === "FEE" ? "" : l.included}</Td>
            <Td className="tabular-nums">{l.kind === "FEE" ? "" : l.billable}</Td>
            <Td className="ltr-value tabular-nums">
              {l.kind === "FEE" ? "" : t("perUnits", { price: l.unitPrice, per: l.per })}
            </Td>
            <Td className="ltr-value tabular-nums">{l.amount}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
