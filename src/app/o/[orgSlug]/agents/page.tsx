import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AgentForm } from "@/components/agents/agent-form";
import { ActionForm, SelectField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { AUTONOMY_FOR } from "@/modules/agents/rules";
import {
  agentInPlan,
  agentControls,
  agentFormOptions,
  listAgents,
  RETENTION_CHOICES,
} from "@/modules/agents/service";
import { agentReadiness } from "@/modules/agents/readiness";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import {
  runAgentNowAction,
  saveAgentAction,
  setActionsPausedAction,
  setWeekStartAction,
  setNotifyHoursAction,
  setRemindersPauseAction,
  setNoteTemplatesAction,
  setRetentionAction,
} from "./actions";
import { WEEK_STARTS } from "@/modules/agents/digest-rules";

/** Agents and what they may do (ADR-140, AgaaS Phase 0). */
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const pad = (h: number) => String(h).padStart(2, "0");

export default async function AgentsPage({ params }: PageProps<"/o/[orgSlug]/agents">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "org.settings.manage")) notFound();
  const [t, tDays, format, agents, o, controls] = await Promise.all([
    getTranslations("agents"),
    getTranslations("salesReport.weekdays"),
    getFormatter(),
    listAgents(ctx),
    agentFormOptions(ctx),
    agentControls(ctx),
  ]);
  // What each agent still needs (ADR-243), shown on its card (ADR-244).
  const setup = new Map((await agentReadiness(ctx)).map((r) => [r.kind, r]));
  const when = (d: Date) =>
    format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone });
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Alert tone="info">{t("draftOnly")}</Alert>
        <Card title={t("actionsTitle")}>
          <div
            className="flex flex-wrap items-center justify-between gap-3"
            data-testid="agent-actions"
          >
            <p className="text-sm">
              {controls.pausedAt
                ? t("actionsPaused", { when: when(controls.pausedAt) })
                : t("actionsRunning")}
            </p>
            {controls.pausedAt ? (
              <ConfirmActionButton
                action={setActionsPausedAction.bind(null, orgSlug, false)}
                label={t("resumeActions")}
                variant="secondary"
              />
            ) : (
              <ConfirmActionButton
                action={setActionsPausedAction.bind(null, orgSlug, true)}
                label={t("pauseActions")}
                confirmMessage={t("pauseConfirm")}
              />
            )}
          </div>
          <ActionForm
            action={setWeekStartAction.bind(null, orgSlug)}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            submitVariant="secondary"
            className="mt-4 flex flex-wrap items-end gap-2"
          >
            <SelectField
              name="weekStart"
              label={t("weekStart")}
              options={WEEK_STARTS.map((d) => ({
                value: String(d),
                label: tDays(String(d) as "1"),
              }))}
              defaultValue={String(controls.weekStart)}
            />
            <p className="text-muted text-xs">{t("weekStartHint")}</p>
          </ActionForm>
          <ActionForm
            action={setRetentionAction.bind(null, orgSlug)}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            submitVariant="secondary"
            className="mt-4 flex flex-wrap items-end gap-2"
          >
            <SelectField
              name="retentionMonths"
              label={t("retention")}
              options={[
                { value: "", label: t("retentionKeepAll") },
                ...RETENTION_CHOICES.map((m) => ({
                  value: String(m),
                  label: t("retentionMonths", { months: m }),
                })),
              ]}
              defaultValue={controls.retentionMonths ? String(controls.retentionMonths) : ""}
            />
            <p className="text-muted text-xs">{t("retentionHint")}</p>
          </ActionForm>
          <ActionForm
            action={setNotifyHoursAction.bind(null, orgSlug)}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            submitVariant="secondary"
            className="mt-4 flex flex-wrap items-end gap-2"
          >
            <SelectField
              name="notifyFrom"
              label={t("notifyFrom")}
              placeholder={t("notifyAnyTime")}
              options={HOURS.map((h) => ({ value: String(h), label: `${pad(h)}:00` }))}
              defaultValue={
                controls.notifyHours.from === null ? "" : String(controls.notifyHours.from)
              }
            />
            <SelectField
              name="notifyUntil"
              label={t("notifyUntil")}
              placeholder={t("notifyAnyTime")}
              options={HOURS.map((h) => ({ value: String(h), label: `${pad(h)}:00` }))}
              defaultValue={
                controls.notifyHours.until === null ? "" : String(controls.notifyHours.until)
              }
            />
            <p className="text-muted w-full text-xs">{t("notifyHoursHint")}</p>
          </ActionForm>
          {controls.remindersPausedUntil && controls.remindersPausedUntil > new Date() ? (
            <ActionForm
              action={setRemindersPauseAction.bind(null, orgSlug, true)}
              submitLabel={t("remindersResume")}
              pendingLabel={t("saving")}
              submitVariant="secondary"
              className="mt-4 flex flex-wrap items-end gap-2"
            >
              <p className="text-sm" data-testid="reminders-paused">
                {t("remindersPausedUntil", {
                  until: format.dateTime(controls.remindersPausedUntil, {
                    dateStyle: "medium",
                    timeZone: ctx.timeZone,
                  }),
                })}
              </p>
            </ActionForm>
          ) : (
            <ActionForm
              action={setRemindersPauseAction.bind(null, orgSlug, false)}
              submitLabel={t("remindersPause")}
              pendingLabel={t("saving")}
              submitVariant="secondary"
              className="mt-4 flex flex-wrap items-end gap-2"
            >
              <label className="text-sm">
                <span className="mb-1 block font-medium">{t("remindersPauseUntil")}</span>
                <input
                  type="date"
                  name="until"
                  className="border-border bg-surface rounded-md border px-3 py-2"
                />
              </label>
              <p className="text-muted w-full text-xs">{t("remindersPauseHint")}</p>
            </ActionForm>
          )}
          <ActionForm
            action={setNoteTemplatesAction.bind(null, orgSlug)}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            submitVariant="secondary"
            className="mt-4 space-y-2"
          >
            <label className="block text-sm" htmlFor="noteTemplates">
              <span className="mb-1 block font-medium">{t("noteTemplates")}</span>
              <textarea
                id="noteTemplates"
                name="noteTemplates"
                rows={4}
                defaultValue={controls.noteTemplates.join("\n")}
                placeholder={[t("noteDefault1"), t("noteDefault2"), t("noteDefault3")].join("\n")}
                className="border-border bg-surface w-full max-w-xl rounded-md border px-3 py-2"
              />
            </label>
            <p className="text-muted text-xs">{t("noteTemplatesHint")}</p>
          </ActionForm>
        </Card>
        {agents.map((a) => (
          <Card key={a.id} title={t(`kinds.${a.kind}.name`)}>
            <div className="space-y-4" data-testid={`agent-${a.kind}`}>
              <p className="text-muted text-sm">{t(`kinds.${a.kind}.does`)}</p>
              <p className="text-sm">
                {a.enabled ? (
                  <Badge tone="success">{t("on")}</Badge>
                ) : (
                  <Badge tone="neutral">{t("off")}</Badge>
                )}{" "}
                {a.enabled && a.runAsName ? t("runsAs", { name: a.runAsName }) : null}
                {a.lastRun ? (
                  <>
                    {" · "}
                    <Link
                      href={`/o/${orgSlug}/agents/runs/${a.lastRun.id}`}
                      className="text-primary hover:underline"
                    >
                      {t("lastRun", {
                        when: when(a.lastRun.startedAt),
                        status: t(`status.${a.lastRun.status}`),
                      })}
                    </Link>
                  </>
                ) : null}
                {a.openProposals ? (
                  <>
                    {" · "}
                    <Link
                      href={`/o/${orgSlug}/agents/inbox`}
                      className="text-primary hover:underline"
                    >
                      {t("openProposals", { count: a.openProposals })}
                    </Link>
                  </>
                ) : null}
              </p>
              {setup.get(a.kind) && !setup.get(a.kind)!.ready ? (
                <Alert tone="info">
                  <span data-testid={`needs-setup-${a.kind}`}>
                    {t("needsSetup", {
                      missing: setup
                        .get(a.kind)!
                        .checks.filter((c) => c.required && !c.ok)
                        .map((c) => t(`setupChecks.${c.key}.label`))
                        .join(", "),
                    })}{" "}
                    <Link
                      href={`/o/${orgSlug}/agents/setup`}
                      className="text-primary hover:underline"
                    >
                      {t("setupTitle")}
                    </Link>
                  </span>
                </Alert>
              ) : null}
              {!agentInPlan(ctx, a.kind) ? (
                <Alert tone="info">
                  <span data-testid={`not-in-plan-${a.kind}`}>{t("notInPlan")}</span>
                </Alert>
              ) : null}
              <AgentForm
                action={saveAgentAction.bind(null, orgSlug, a.kind)}
                kind={a.kind}
                defaults={{
                  enabled: a.enabled,
                  autonomy: a.autonomy,
                  runHour: a.runHour,
                  runDays: a.runDays,
                  extraRunHours: a.extraRunHours,
                  ...a.settings,
                }}
                options={{
                  autonomy: AUTONOMY_FOR[a.kind].map((k) => ({
                    value: k,
                    label: t(`autonomy.${a.kind}.${k}` as "autonomy.REPLENISHMENT.SUGGEST"),
                  })),
                  hours: Array.from({ length: 24 }, (_, h) => ({
                    value: String(h),
                    label: `${String(h).padStart(2, "0")}:00`,
                  })),
                  weekdays: (["1", "2", "3", "4", "5", "6", "7"] as const).map((d) => ({
                    value: d,
                    label: tDays(d),
                  })),
                  warehouses: o.warehouses.map((w) => ({
                    value: w.id,
                    label: `${w.code} — ${w.name}`,
                  })),
                  branches: o.branches.map((b) => ({
                    value: b.id,
                    label: `${b.code} — ${b.name}`,
                  })),
                  members: o.members.map((m) => ({ value: m.id, label: m.name })),
                  stockWarehouses: o.stockWarehouses.map((w) => ({
                    value: w.id,
                    label: `${w.code} — ${w.name}`,
                  })),
                  suppliers: o.suppliers.map((s) => ({
                    value: s.id,
                    label: `${s.code} — ${s.name}`,
                  })),
                  deliveryConnectors: o.deliveryConnectors.map((c) => ({
                    value: c.id,
                    label: c.name,
                  })),
                  bases: (["MIN_MAX", "FORECAST"] as const).map((k) => ({
                    value: k,
                    label: t(`bases.${k}`),
                  })),
                }}
                labels={{
                  save: t("save"),
                  saving: t("saving"),
                  enabled: t("enabled"),
                  autonomy: t("autonomyLabel"),
                  runHour: t("runHour"),
                  runDays: t("runDays"),
                  extraRunHours: t("extraRunHours"),
                  extraRunHoursHint: t("extraRunHoursHint"),
                  warehouses: t("warehouses"),
                  warehousesHint: t("warehousesHint"),
                  basis: t("basis"),
                  branches: t("branches"),
                  branchesHint: t("branchesHint"),
                  cashTolerance: t("cashTolerance"),
                  voidAlertPercent: t("voidAlertPercent"),
                  salesDropPercent: t("salesDropPercent"),
                  minCreditAmount: t("minCreditAmount"),
                  uninvoicedAfterDays: t("uninvoicedAfterDays"),
                  photoDraftDays: t("photoDraftDays"),
                  priceListTolerancePercent: t("priceListTolerancePercent"),
                  complianceBelowPercent: t("complianceBelowPercent"),
                  expiringWithinDays: t("expiringWithinDays"),
                  readingsPerDay: t("readingsPerDay"),
                  effectiveInDays: t("effectiveInDays"),
                  limitsTitle: t("limitsTitle"),
                  limitsHint: t("limitsHint"),
                  maxOrderAmount: t("maxOrderAmount"),
                  maxDailyAmount: t("maxDailyAmount"),
                  maxActionsPerRun: t("maxActionsPerRun"),
                  maxIncreasePercent: t("maxIncreasePercent"),
                  holdHours: t("holdHours"),
                  investigateCritical: t("investigateCritical"),
                  investigateCriticalHint: t("investigateCriticalHint"),
                  escalateAfterHours: t("escalateAfterHours"),
                  escalateAfterHoursHint: t("escalateAfterHoursHint"),
                  expireAfterDays: t("expireAfterDays"),
                  expireAfterDaysHint: t("expireAfterDaysHint"),
                  escalateBackup: t("escalateBackup"),
                  escalateBackupNone: t("escalateBackupNone"),
                  escalateBackupHint: t("escalateBackupHint"),
                  proposeRecipeChanges: t("proposeRecipeChanges"),
                  proposeRecipeChangesHint: t("proposeRecipeChangesHint"),
                  supplierLimitsTitle: t("supplierLimitsTitle"),
                  supplierLimitsHint: t("supplierLimitsHint"),
                  warehouseLimitsTitle: t("warehouseLimitsTitle"),
                  warehouseLimitsHint: t("warehouseLimitsHint"),
                  horizonDays: t("horizonDays"),
                  usageDays: t("usageDays"),
                  wasteIncreasePercent: t("wasteIncreasePercent"),
                  minWasteValue: t("minWasteValue"),
                  stockWarehousesHint: t("stockWarehousesHint"),
                  labourTargetPercent: t("labourTargetPercent"),
                  minSalesPerLabourHour: t("minSalesPerLabourHour"),
                  maxSalesPerLabourHour: t("maxSalesPerLabourHour"),
                  labourWeeks: t("labourWeeks"),
                  labourTargetsHint: t("labourTargetsHint"),
                  priceRisePercent: t("priceRisePercent"),
                  switchSavingPercent: t("switchSavingPercent"),
                  rfqRisePercent: t("rfqRisePercent"),
                  draftRoster: t("draftRoster"),
                  priceAgeDays: t("priceAgeDays"),
                  maxTransferValue: t("maxTransferValue"),
                  maxCreditAmount: t("maxCreditAmount"),
                  holdAfterHours: t("holdAfterHours"),
                  lookbackDays: t("lookbackDays"),
                  reportUnknown: t("reportUnknown"),
                  forecastErrorPercent: t("forecastErrorPercent"),
                  checkAllergens: t("checkAllergens"),
                  checkEmployees: t("checkEmployees"),
                  minReceipts: t("minReceipts"),
                  coverDays: t("coverDays"),
                  minUnits: t("minUnits"),
                  backUnits: t("backUnits"),
                  showLeftBelow: t("showLeftBelow"),
                  useForecast: t("useForecast"),
                  onTimePercent: t("onTimePercent"),
                  fillPercent: t("fillPercent"),
                  rejectPercent: t("rejectPercent"),
                  overdueDays: t("overdueDays"),
                  leadTimeGapDays: t("leadTimeGapDays"),
                  checkFoodSafety: t("checkFoodSafety"),
                  checkBusinessCustomers: t("checkBusinessCustomers"),
                  proposeDuplicates: t("proposeDuplicates"),
                  withinDays: t("withinDays"),
                  includeTraining: t("includeTraining"),
                  maxSharePercent: t("maxSharePercent"),
                  risePercent: t("risePercent"),
                  meterSpikePercent: t("meterSpikePercent"),
                  periodDays: t("periodDays"),
                  variancePercent: t("variancePercent"),
                  minValue: t("minValue"),
                  connectorRatesTitle: t("connectorRatesTitle"),
                  branchRunHour: t("branchRunHour"),
                  branchRunHourNone: t("branchRunHourNone"),
                  connectorRatesHint: t("connectorRatesHint"),
                  minClaimAmount: t("minClaimAmount"),
                  agreedCommissionPercent: t("agreedCommissionPercent"),
                  branchOverridesTitle: t("branchOverridesTitle"),
                  branchOverridesHint: t("branchOverridesHint"),
                  branchOff: t("branchOff"),
                  actSavingPercent: t("actSavingPercent"),
                  lapsedDays: t("lapsedDays"),
                  lostDays: t("lostDays"),
                  minOrders: t("minOrders"),
                  channel: t("channel"),
                  winBackMessage: t("winBackMessage"),
                  winBackSubject: t("winBackSubject"),
                  winBackHint: t("winBackHint"),
                }}
              />
              <div className="border-border border-t pt-4">
                <ActionForm
                  action={runAgentNowAction.bind(null, orgSlug, a.kind)}
                  submitLabel={t("runNow")}
                  pendingLabel={t("running")}
                  submitVariant="secondary"
                >
                  <p className="text-muted text-xs">{t("runNowHint")}</p>
                </ActionForm>
                <Link
                  href={`/o/${orgSlug}/agents/preview/${a.kind}`}
                  className="text-primary mt-2 inline-block text-sm hover:underline"
                >
                  {t("previewLink")}
                </Link>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
