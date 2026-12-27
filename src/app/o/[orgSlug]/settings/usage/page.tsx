import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, TextField } from "@/components/forms/fields";
import { Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { monthOf } from "@/modules/usage/rules";
import { usageSummary } from "@/modules/usage/service";
import { myBilling } from "@/modules/billing/service";
import { Badge } from "@/components/ui/primitives";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { saveUsageLimitsAction } from "./actions";

const shift = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};

/** What the organization used, against its own limits, and the monthly statement (ADR-146). */
export default async function UsagePage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/settings/usage">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "org.settings.manage")) notFound();
  const [t, tAll, format, u, billing] = await Promise.all([
    getTranslations("usage"),
    getTranslations(),
    getFormatter(),
    usageSummary(ctx, typeof sp.month === "string" ? sp.month : undefined),
    myBilling(ctx),
  ]);
  const n = (v: number) => format.number(v);
  const base = `/o/${orgSlug}/settings/usage`;
  const limitRow = (key: "agentActionsPerMonth" | "aiTokensPerMonth" | "mcpCallsPerDay") => {
    const limit = u.limits[key];
    return (
      <tr key={key}>
        <Td>{t(`limits.${key}`)}</Td>
        <Td className="tabular-nums">{n(u.used[key])}</Td>
        <Td className="tabular-nums">{limit === null ? t("noLimit") : n(limit)}</Td>
        <Td className="tabular-nums">
          {limit === null
            ? "—"
            : limit === 0
              ? "100%"
              : `${Math.min(Math.round((u.used[key] / limit) * 100), 999)}%`}
        </Td>
      </tr>
    );
  };
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("planTitle")}>
          <div className="space-y-3 text-sm" data-testid="billing-plan">
            {billing.plan ? (
              <>
                <p>
                  {t("onPlan", {
                    plan: billing.plan.name,
                    fee: billing.plan.monthlyFee.toString(),
                    currency: billing.plan.currency,
                  })}
                </p>
                <ul className="text-muted list-disc ps-5" data-testid="plan-includes">
                  <li>
                    {billing.plan.restrictModules
                      ? t("planModules", {
                          names: billing.plan.modules
                            .map((k) => tAll(`features.modules.${k}` as "features.modules.pos"))
                            .join(", "),
                        })
                      : t("planAllModules")}
                  </li>
                  <li>
                    {billing.plan.restrictAgents
                      ? t("planAgents", {
                          names: billing.plan.agents
                            .map((k) =>
                              tAll(`agents.kinds.${k}.name` as "agents.kinds.REPLENISHMENT.name"),
                            )
                            .join(", "),
                        })
                      : t("planAllAgents")}
                  </li>
                  {billing.plan.maxMembers ? (
                    <li>{t("planMembers", { n: billing.plan.maxMembers })}</li>
                  ) : null}
                  {billing.plan.maxBranches ? (
                    <li>{t("planBranches", { n: billing.plan.maxBranches })}</li>
                  ) : null}
                </ul>
              </>
            ) : (
              <p className="text-muted">{t("noPlan")}</p>
            )}
            {billing.statements.length ? (
              <Table label={t("statementsTitle")}>
                <thead>
                  <tr>
                    <Th>{t("month")}</Th>
                    <Th>{t("subtotal")}</Th>
                    <Th>{t("tax")}</Th>
                    <Th>{t("total")}</Th>
                    <Th>{t("statementStatus")}</Th>
                    <Th>{t("payment")}</Th>
                    <Th>{t("invoice")}</Th>
                  </tr>
                </thead>
                <tbody data-testid="statements">
                  {billing.statements.map((st) => (
                    <tr key={st.id}>
                      <Td className="ltr-value">{st.month}</Td>
                      <Td className="ltr-value tabular-nums">{st.subtotal.toString()}</Td>
                      <Td className="ltr-value tabular-nums">
                        {st.taxLabel ? `${st.taxLabel}: ${st.taxAmount.toString()}` : "—"}
                      </Td>
                      <Td className="ltr-value tabular-nums">
                        {st.total.toString()} {st.currency}
                      </Td>
                      <Td>
                        <Badge tone={st.status === "ISSUED" ? "success" : "warning"}>
                          {t(`statementStatuses.${st.status as "DRAFT"}`)}
                        </Badge>
                      </Td>
                      <Td>
                        {st.position ? (
                          <div className="space-y-1">
                            <Badge
                              tone={
                                st.position.status === "PAID"
                                  ? "success"
                                  : st.position.overdue
                                    ? "danger"
                                    : "warning"
                              }
                            >
                              {st.position.overdue
                                ? t("overdue")
                                : t(`payStatus.${st.position.status}`)}
                            </Badge>
                            <div className="ltr-value text-xs tabular-nums">
                              {t("paid")} {st.position.paid}
                              {st.position.credited !== "0.00"
                                ? ` · ${t("credited")} ${st.position.credited}`
                                : ""}{" "}
                              · {t("balance")} {st.position.balance}
                              {st.dueOn
                                ? ` · ${t("dueOn")} ${st.dueOn.toISOString().slice(0, 10)}`
                                : ""}
                            </div>
                          </div>
                        ) : (
                          "—"
                        )}
                      </Td>
                      <Td>
                        {st.invoiceNumber ? (
                          <a
                            href={`${base}/statements/${st.id}/pdf`}
                            className="text-primary hover:underline"
                          >
                            <span className="ltr-value">{st.invoiceNumber}</span> ·{" "}
                            {t("invoicePdf")}
                          </a>
                        ) : (
                          "—"
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
            {billing.statements.some((st) => st.creditNotes.length) ? (
              <div>
                <h3 className="mb-1 font-medium">{t("creditNotesTitle")}</h3>
                <ul className="space-y-1" data-testid="credit-notes">
                  {billing.statements.flatMap((st) =>
                    st.creditNotes.map((c) => (
                      <li key={c.id}>
                        <span className="ltr-value tabular-nums">
                          {c.number} · {st.month} · {c.amount.toString()} {st.currency}
                        </span>
                        {c.taxAmount.toString() !== "0"
                          ? ` (${t("creditTax", { tax: c.taxAmount.toString() })})`
                          : ""}{" "}
                        · {c.reason}
                        {st.invoiceNumber ? (
                          <>
                            {" "}
                            ·{" "}
                            <a
                              href={`${base}/credit-notes/${c.id}/pdf`}
                              className="text-primary hover:underline"
                            >
                              {t("creditNotePdf")}
                            </a>
                          </>
                        ) : null}
                      </li>
                    )),
                  )}
                </ul>
              </div>
            ) : null}
            {billing.statements.some((st) => st.payments.length) ? (
              <div>
                <h3 className="mb-1 font-medium">{t("paymentsTitle")}</h3>
                <ul className="space-y-1" data-testid="payments">
                  {billing.statements.flatMap((st) =>
                    st.payments.map((p) => (
                      <li key={p.id} className={p.voidedAt ? "text-muted line-through" : ""}>
                        <span className="ltr-value tabular-nums">{st.month}</span> ·{" "}
                        {t("paymentLine", {
                          date: p.paidOn.toISOString().slice(0, 10),
                          amount: p.amount.toString(),
                          currency: st.currency,
                          method: t(`methods.${p.method as "OTHER"}`),
                        })}
                        {p.reference ? ` · ${p.reference}` : ""}
                        {p.voidedAt ? ` (${t("voided", { reason: p.voidReason ?? "" })})` : ""}
                      </li>
                    )),
                  )}
                </ul>
              </div>
            ) : null}
          </div>
        </Card>
        <Card title={t("limitsTitle")}>
          <Table label={t("limitsTitle")}>
            <thead>
              <tr>
                <Th>{t("limit")}</Th>
                <Th>{t("usedNow")}</Th>
                <Th>{t("cap")}</Th>
                <Th>{t("share")}</Th>
              </tr>
            </thead>
            <tbody data-testid="usage-limits">
              {limitRow("agentActionsPerMonth")}
              {limitRow("aiTokensPerMonth")}
              {limitRow("mcpCallsPerDay")}
            </tbody>
          </Table>
          <ActionForm
            action={saveUsageLimitsAction.bind(null, orgSlug)}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            className="mt-4 space-y-3"
          >
            <p className="text-muted text-xs">{t("limitsHint")}</p>
            <div className="grid gap-4 sm:grid-cols-3">
              {(["agentActionsPerMonth", "aiTokensPerMonth", "mcpCallsPerDay"] as const).map(
                (k) => (
                  <TextField
                    key={k}
                    name={k}
                    label={t(`limits.${k}`)}
                    defaultValue={u.limits[k] === null ? "" : String(u.limits[k])}
                    inputMode="numeric"
                    dir="ltr"
                  />
                ),
              )}
            </div>
          </ActionForm>
        </Card>
        <Card
          title={t("monthTitle", { month: u.month })}
          actions={
            <div className="flex flex-wrap gap-3 text-sm">
              <Link
                href={`${base}?month=${shift(u.month, -1)}`}
                className="text-primary hover:underline"
              >
                {t("previous")}
              </Link>
              {u.month < u.currentMonth ? (
                <Link
                  href={`${base}?month=${shift(u.month, 1)}`}
                  className="text-primary hover:underline"
                >
                  {t("next")}
                </Link>
              ) : null}
              <a href={`${base}/export?month=${u.month}`} className="text-primary hover:underline">
                {t("statementCsv")}
              </a>
              <a
                href={`${base}/export?month=${u.month}&format=xlsx`}
                className="text-primary hover:underline"
              >
                {t("statementXlsx")}
              </a>
            </div>
          }
        >
          {u.lines.length === 0 ? (
            <EmptyState
              title={t("nothing", {
                from: monthOf(`${u.month}-01`).from,
                to: monthOf(`${u.month}-01`).to,
              })}
            />
          ) : (
            <Table label={t("monthTitle", { month: u.month })}>
              <thead>
                <tr>
                  <Th>{t("metric")}</Th>
                  <Th>{t("dimension")}</Th>
                  <Th>{t("quantity")}</Th>
                </tr>
              </thead>
              <tbody data-testid="usage-lines">
                {u.lines.map((l) => (
                  <tr key={`${l.metric}:${l.dimension}`}>
                    <Td>{t(`metrics.${l.metric.replace(".", "_") as "agent_runs"}`)}</Td>
                    <Td className="ltr-value font-mono text-xs">{l.dimension || "—"}</Td>
                    <Td className="tabular-nums">{n(l.quantity)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <p className="text-muted mt-3 text-xs">{t("noPrices")}</p>
        </Card>
      </div>
    </>
  );
}
