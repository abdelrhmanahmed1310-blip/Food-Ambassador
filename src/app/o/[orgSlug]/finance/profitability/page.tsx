import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, CheckboxGroup, SelectField, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { buttonClass, inputClass } from "@/components/ui/styles";
import { EXPENSE_GROUPS } from "@/modules/finance/expense-rules";
import {
  canSeeProfitability,
  listInvestments,
  profitPlanner,
} from "@/modules/finance/profitability";
import { DEFAULT_VARIABLE_GROUPS } from "@/modules/finance/profitability-rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { moneyFormatter } from "@/server/inventory-view";
import {
  archiveInvestmentAction,
  archiveScenarioAction,
  createInvestmentAction,
  createScenarioAction,
} from "./actions";

/** Profitability: break-even, what-if scenarios and investment cases (ADR-321). */
export default async function ProfitabilityPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/finance/profitability">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeProfitability(ctx)) notFound();
  const sp = await searchParams;
  const branchId = (Array.isArray(sp.branch) ? sp.branch[0] : sp.branch) ?? undefined;
  const [t, tc, te, format, plan, investments] = await Promise.all([
    getTranslations("profitability"),
    getTranslations("common"),
    getTranslations("expenses"),
    getFormatter(),
    profitPlanner(ctx, branchId),
    listInvestments(ctx),
  ]);
  const currency = plan.branch ? plan.currency! : ctx.baseCurrency;
  const money = (await moneyFormatter(currency)).money;
  const pct = (v: { toString(): string } | null) => (v === null ? "—" : `${v.toString()}%`);
  const groupLabel = (g: string) => te(`groups.${g as "OTHER"}`);
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        {!plan.branch ? (
          <Alert tone="info">{t("noBranches")}</Alert>
        ) : (
          <>
            <form method="get" className="flex items-end gap-2">
              <label className="text-sm font-medium">
                {t("branch")}
                <select
                  name="branch"
                  defaultValue={plan.branch.id}
                  className={`${inputClass} mt-1`}
                >
                  {plan.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className={buttonClass("secondary")}>
                {t("show")}
              </button>
            </form>

            <Card title={t("actualTitle")}>
              <p className="text-muted mb-3 text-xs" data-testid="profit-basis">
                {t("actualBasis", { from: plan.period.from, to: plan.period.to })}
              </p>
              {!plan.hasSales ? (
                <p className="text-sm" data-testid="profit-no-sales">
                  {t("noSales")}
                </p>
              ) : (
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="profit-actual">
                  {(
                    [
                      ["sales", money(plan.actual!.sales)],
                      ["variable", money(plan.actual!.variable)],
                      ["fixed", money(plan.actual!.fixed)],
                      ["profit", money(plan.actual!.profit)],
                      ["contributionPct", pct(plan.actual!.contributionPct)],
                      [
                        "breakEven",
                        plan.actual!.breakEvenSales
                          ? money(plan.actual!.breakEvenSales)
                          : t("noBreakEven"),
                      ],
                      ["marginOfSafety", pct(plan.actual!.marginOfSafetyPct)],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="border-border rounded-lg border p-3">
                      <dt className="text-muted text-xs">{t(`figures.${k}`)}</dt>
                      <dd className="ltr-value mt-1 font-semibold tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="text-muted mt-3 text-xs">
                {t("splitHint", { groups: DEFAULT_VARIABLE_GROUPS.map(groupLabel).join(", ") })}
              </p>
            </Card>

            <Card title={t("scenariosTitle")}>
              <p className="text-muted mb-3 text-xs">{t("forecastNote")}</p>
              {plan.scenarios.length === 0 ? (
                <p className="text-muted text-sm">{t("noScenarios")}</p>
              ) : (
                <Table label={t("scenariosTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("scenario")}</Th>
                      <Th>{t("changes")}</Th>
                      <Th>{t("figures.sales")}</Th>
                      <Th>{t("figures.profit")}</Th>
                      <Th>{t("profitChange")}</Th>
                      <Th>{t("figures.breakEven")}</Th>
                      {plan.can.plan ? <Th>{""}</Th> : null}
                    </tr>
                  </thead>
                  <tbody data-testid="profit-scenarios">
                    {plan.scenarios.map((s) => (
                      <tr key={s.id}>
                        <Td>
                          {s.name}
                          <span className="ms-2">
                            <Badge tone="muted">{t("forecast")}</Badge>
                          </span>
                        </Td>
                        <Td className="text-xs">
                          {t("changeLine", {
                            price: s.changes.price,
                            volume: s.changes.volume,
                            foodCost: s.changes.foodCost,
                            fixed: money(s.changes.fixed),
                          })}
                        </Td>
                        <Td className="ltr-value tabular-nums">{money(s.after.sales)}</Td>
                        <Td className="ltr-value tabular-nums">{money(s.after.profit)}</Td>
                        <Td
                          className={`ltr-value tabular-nums ${s.profitChange.isNegative() ? "text-danger" : "text-success"}`}
                        >
                          {s.profitChange.isNegative() ? "" : "+"}
                          {money(s.profitChange)}
                        </Td>
                        <Td className="ltr-value tabular-nums">
                          {s.after.breakEvenSales
                            ? money(s.after.breakEvenSales)
                            : t("noBreakEven")}
                        </Td>
                        {plan.can.plan ? (
                          <Td>
                            <ActionForm
                              action={archiveScenarioAction.bind(null, orgSlug, s.id)}
                              submitLabel={t("archive")}
                              submitVariant="secondary"
                              className=""
                            >
                              {null}
                            </ActionForm>
                          </Td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {plan.can.plan && plan.hasSales ? (
                <div className="mt-4">
                  <ActionForm
                    action={createScenarioAction.bind(null, orgSlug)}
                    submitLabel={t("addScenario")}
                    className="grid gap-3 sm:grid-cols-5"
                  >
                    <input type="hidden" name="branchId" value={plan.branch.id} />
                    <TextField name="name" label={t("scenario")} />
                    <TextField
                      name="priceChangePct"
                      label={t("priceChange")}
                      inputMode="decimal"
                      dir="ltr"
                      optionalLabel={tc("optional")}
                    />
                    <TextField
                      name="volumeChangePct"
                      label={t("volumeChange")}
                      inputMode="decimal"
                      dir="ltr"
                      optionalLabel={tc("optional")}
                    />
                    <TextField
                      name="foodCostChangePct"
                      label={t("foodCostChange")}
                      inputMode="decimal"
                      dir="ltr"
                      optionalLabel={tc("optional")}
                    />
                    <TextField
                      name="fixedCostChange"
                      label={t("fixedChange", { currency })}
                      inputMode="decimal"
                      dir="ltr"
                      optionalLabel={tc("optional")}
                    />
                    <div className="sm:col-span-5">
                      <CheckboxGroup
                        name="variableGroups"
                        legend={t("variableGroups")}
                        options={EXPENSE_GROUPS.map((g) => ({ value: g, label: groupLabel(g) }))}
                        defaultValues={[...DEFAULT_VARIABLE_GROUPS]}
                      />
                    </div>
                  </ActionForm>
                </div>
              ) : null}
            </Card>
          </>
        )}

        <Card title={t("investmentsTitle")}>
          <p className="text-muted mb-3 text-xs">{t("investmentsNote")}</p>
          {investments.length === 0 ? (
            <p className="text-muted text-sm">{t("noInvestments")}</p>
          ) : (
            <Table label={t("investmentsTitle")}>
              <thead>
                <tr>
                  <Th>{t("investmentName")}</Th>
                  <Th>{t("investment")}</Th>
                  <Th>{t("monthlyBenefit")}</Th>
                  <Th>{t("payback")}</Th>
                  <Th>{t("roi")}</Th>
                  <Th>{t("npv")}</Th>
                  {plan.can.plan ? <Th>{""}</Th> : null}
                </tr>
              </thead>
              <tbody data-testid="investments">
                {investments.map((c) => (
                  <tr key={c.id}>
                    <Td>
                      {c.name}
                      {c.scenario ? (
                        <span className="text-muted block text-xs">
                          {t("fromScenario", { name: c.scenario })}
                        </span>
                      ) : null}
                    </Td>
                    <Td className="ltr-value tabular-nums">{`${format.number(Number(c.investment))} ${c.currency}`}</Td>
                    <Td className="ltr-value tabular-nums">{`${format.number(Number(c.monthlyBenefit))} ${c.currency}`}</Td>
                    <Td className="tabular-nums">
                      {c.returns.paybackMonths === null
                        ? t("noPayback", { months: c.months })
                        : t("paybackMonths", { months: c.returns.paybackMonths.toString() })}
                    </Td>
                    <Td className="tabular-nums">
                      {t("roiLine", { pct: c.returns.roiPct.toString(), months: c.months })}
                    </Td>
                    <Td className="ltr-value tabular-nums">
                      {c.returns.npv === null
                        ? "—"
                        : `${format.number(Number(c.returns.npv))} ${c.currency}`}
                      {c.discountRatePct ? (
                        <span className="text-muted block text-xs">
                          {t("atRate", { rate: c.discountRatePct })}
                        </span>
                      ) : null}
                    </Td>
                    {plan.can.plan ? (
                      <Td>
                        <ActionForm
                          action={archiveInvestmentAction.bind(null, orgSlug, c.id)}
                          submitLabel={t("archive")}
                          submitVariant="secondary"
                          className=""
                        >
                          {null}
                        </ActionForm>
                      </Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {plan.can.plan ? (
            <div className="mt-4">
              <ActionForm
                action={createInvestmentAction.bind(null, orgSlug)}
                submitLabel={t("addInvestment")}
                className="grid gap-3 sm:grid-cols-4"
              >
                <TextField name="name" label={t("investmentName")} />
                <TextField
                  name="currency"
                  label={t("currency")}
                  defaultValue={currency}
                  dir="ltr"
                />
                <TextField
                  name="investment"
                  label={t("investment")}
                  inputMode="decimal"
                  dir="ltr"
                />
                <TextField
                  name="monthlyBenefit"
                  label={t("monthlyBenefit")}
                  hint={t("monthlyBenefitHint")}
                  inputMode="decimal"
                  dir="ltr"
                />
                <TextField
                  name="months"
                  label={t("months")}
                  defaultValue="36"
                  inputMode="numeric"
                  dir="ltr"
                />
                <TextField
                  name="discountRatePct"
                  label={t("discountRate")}
                  inputMode="decimal"
                  dir="ltr"
                  optionalLabel={tc("optional")}
                />
                {plan.branch && plan.scenarios.length ? (
                  <SelectField
                    name="scenarioId"
                    label={t("linkScenario")}
                    placeholder={t("noScenario")}
                    options={plan.scenarios.map((s) => ({
                      value: s.id,
                      label: `${s.name} (${s.profitChange.isNegative() ? "" : "+"}${s.profitChange.toFixed(2)})`,
                    }))}
                  />
                ) : null}
                <TextField name="note" label={t("note")} optionalLabel={tc("optional")} />
              </ActionForm>
            </div>
          ) : null}
        </Card>
        <p className="text-muted text-xs">
          <Link href={`/o/${orgSlug}/finance/pnl`} className="text-primary hover:underline">
            {t("toPnl")}
          </Link>
        </p>
      </div>
    </>
  );
}
