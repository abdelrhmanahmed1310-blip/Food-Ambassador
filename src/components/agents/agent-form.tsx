"use client";

import {
  ActionForm,
  CheckboxField,
  CheckboxGroup,
  SelectField,
  TextField,
} from "@/components/forms/fields";
import { OVERRIDE_FIELDS } from "@/modules/agents/branch-plans";
import type { ActionState } from "@/components/forms/action-state";

type Action = (state: ActionState, formData: FormData) => Promise<ActionState>;
type Option = { value: string; label: string };

/** One agent's settings (ADR-140): on/off, how far it may go, when it runs, what it covers. */
export function AgentForm({
  action,
  kind,
  defaults,
  options,
  labels,
}: {
  action: Action;
  kind:
    | "REPLENISHMENT"
    | "DAILY_CLOSE"
    | "INVOICE_MATCHING"
    | "FOOD_SAFETY"
    | "MENU_MARGIN"
    | "WASTE_EXPIRY"
    | "LABOUR_SALES"
    | "SUPPLIER_PRICES"
    | "WIN_BACK"
    | "DELIVERY_PAYOUTS"
    | "ALLERGEN_LABELS"
    | "MASTER_DATA"
    | "PEOPLE_COMPLIANCE"
    | "UTILITIES"
    | "USAGE_VARIANCE"
    | "GO_LIVE"
    | "SUPPLIER_DELIVERY"
    | "PREP_PLANNING"
    | "SOLD_OUT";
  defaults: {
    enabled: boolean;
    autonomy: string;
    runHour: number;
    runDays: number[];
    extraRunHours?: number[];
    warehouseIds?: string[];
    basis?: string;
    branchIds?: string[];
    cashTolerance?: string;
    voidAlertPercent?: number;
    salesDropPercent?: number;
    minCreditAmount?: string;
    uninvoicedAfterDays?: number;
    photoDraftDays?: number;
    priceListTolerancePercent?: number;
    complianceBelowPercent?: number;
    expiringWithinDays?: number;
    readingsPerDay?: number;
    effectiveInDays?: number;
    maxOrderAmount?: string;
    maxDailyAmount?: string;
    supplierLimits?: Array<{ supplierId: string; maxOrderAmount: string }>;
    warehouseLimits?: Array<{ warehouseId: string; maxOrderAmount: string }>;
    horizonDays?: number;
    usageDays?: number;
    wasteIncreasePercent?: number;
    minWasteValue?: string;
    labourTargetPercent?: number | null;
    minSalesPerLabourHour?: string | null;
    maxSalesPerLabourHour?: string | null;
    weeks?: number;
    priceRisePercent?: number;
    switchSavingPercent?: number;
    rfqRisePercent?: number;
    draftRoster?: boolean;
    priceAgeDays?: number;
    maxTransferValue?: string;
    maxCreditAmount?: string;
    holdAfterHours?: number;
    lookbackDays?: number;
    minClaimAmount?: string;
    agreedCommissionPercent?: number | null;
    reportUnknown?: boolean;
    forecastErrorPercent?: number;
    checkAllergens?: boolean;
    checkEmployees?: boolean;
    minReceipts?: number;
    coverDays?: number;
    minUnits?: number;
    backUnits?: number;
    showLeftBelow?: number;
    useForecast?: boolean;
    onTimePercent?: number;
    fillPercent?: number;
    rejectPercent?: number;
    overdueDays?: number;
    leadTimeGapDays?: number;
    checkFoodSafety?: boolean;
    checkBusinessCustomers?: boolean;
    proposeDuplicates?: boolean;
    withinDays?: number;
    includeTraining?: boolean;
    maxSharePercent?: number;
    risePercent?: number;
    meterSpikePercent?: number;
    periodDays?: number;
    variancePercent?: number;
    minValue?: string;
    connectorRates?: Array<{ connectorId: string; agreedCommissionPercent: number }>;
    branchOverrides?: Array<{ branchId: string; off?: boolean } & Record<string, unknown>>;
    actSavingPercent?: number;
    lapsedDays?: number;
    lostDays?: number;
    minOrders?: number;
    channel?: string;
    message?: string;
    subject?: string;
    maxActionsPerRun?: number;
    maxIncreasePercent?: number;
    holdHours?: number;
    investigateCritical?: boolean;
    escalateAfterHours?: number;
    expireAfterDays?: number;
    escalateBackupUserId?: string;
    proposeRecipeChanges?: boolean;
  };
  options: {
    autonomy: Option[];
    hours: Option[];
    weekdays: Option[];
    warehouses: Option[];
    branches: Option[];
    bases: Option[];
    suppliers: Option[];
    deliveryConnectors: Option[];
    stockWarehouses: Option[];
    members: Option[];
  };
  labels: Record<
    | "save"
    | "saving"
    | "enabled"
    | "autonomy"
    | "runHour"
    | "runDays"
    | "extraRunHours"
    | "extraRunHoursHint"
    | "warehouses"
    | "warehousesHint"
    | "basis"
    | "branches"
    | "branchesHint"
    | "cashTolerance"
    | "voidAlertPercent"
    | "salesDropPercent"
    | "minCreditAmount"
    | "uninvoicedAfterDays"
    | "photoDraftDays"
    | "priceListTolerancePercent"
    | "complianceBelowPercent"
    | "expiringWithinDays"
    | "readingsPerDay"
    | "effectiveInDays"
    | "limitsTitle"
    | "limitsHint"
    | "maxOrderAmount"
    | "maxDailyAmount"
    | "maxActionsPerRun"
    | "maxIncreasePercent"
    | "holdHours"
    | "investigateCritical"
    | "investigateCriticalHint"
    | "escalateAfterHours"
    | "escalateAfterHoursHint"
    | "expireAfterDays"
    | "expireAfterDaysHint"
    | "escalateBackup"
    | "escalateBackupNone"
    | "escalateBackupHint"
    | "proposeRecipeChanges"
    | "proposeRecipeChangesHint"
    | "supplierLimitsTitle"
    | "supplierLimitsHint"
    | "warehouseLimitsTitle"
    | "warehouseLimitsHint"
    | "horizonDays"
    | "usageDays"
    | "wasteIncreasePercent"
    | "minWasteValue"
    | "stockWarehousesHint"
    | "labourTargetPercent"
    | "minSalesPerLabourHour"
    | "maxSalesPerLabourHour"
    | "labourWeeks"
    | "labourTargetsHint"
    | "priceRisePercent"
    | "switchSavingPercent"
    | "rfqRisePercent"
    | "draftRoster"
    | "priceAgeDays"
    | "maxTransferValue"
    | "maxCreditAmount"
    | "holdAfterHours"
    | "lookbackDays"
    | "minClaimAmount"
    | "agreedCommissionPercent"
    | "reportUnknown"
    | "forecastErrorPercent"
    | "checkAllergens"
    | "checkEmployees"
    | "minReceipts"
    | "coverDays"
    | "minUnits"
    | "backUnits"
    | "showLeftBelow"
    | "useForecast"
    | "onTimePercent"
    | "fillPercent"
    | "rejectPercent"
    | "overdueDays"
    | "leadTimeGapDays"
    | "checkFoodSafety"
    | "checkBusinessCustomers"
    | "proposeDuplicates"
    | "withinDays"
    | "includeTraining"
    | "maxSharePercent"
    | "risePercent"
    | "meterSpikePercent"
    | "periodDays"
    | "variancePercent"
    | "minValue"
    | "connectorRatesTitle"
    | "branchRunHour"
    | "branchRunHourNone"
    | "connectorRatesHint"
    | "branchOverridesTitle"
    | "branchOverridesHint"
    | "branchOff"
    | "actSavingPercent"
    | "lapsedDays"
    | "lostDays"
    | "minOrders"
    | "channel"
    | "winBackMessage"
    | "winBackSubject"
    | "winBackHint",
    string
  >;
}) {
  return (
    <ActionForm action={action} submitLabel={labels.save} pendingLabel={labels.saving}>
      <CheckboxField name="enabled" label={labels.enabled} defaultChecked={defaults.enabled} />
      <div>
        <CheckboxField
          name="investigateCritical"
          label={labels.investigateCritical}
          defaultChecked={defaults.investigateCritical ?? false}
        />
        <p className="text-muted mt-1 text-xs">{labels.investigateCriticalHint}</p>
      </div>
      <div>
        <TextField
          name="escalateAfterHours"
          label={labels.escalateAfterHours}
          defaultValue={String(defaults.escalateAfterHours ?? 24)}
          inputMode="numeric"
          dir="ltr"
        />
        <p className="text-muted mt-1 text-xs">{labels.escalateAfterHoursHint}</p>
      </div>
      <div>
        <TextField
          name="expireAfterDays"
          label={labels.expireAfterDays}
          defaultValue={String(defaults.expireAfterDays ?? 0)}
          inputMode="numeric"
          dir="ltr"
        />
        <p className="text-muted mt-1 text-xs">{labels.expireAfterDaysHint}</p>
      </div>
      <div>
        <SelectField
          name="escalateBackupUserId"
          label={labels.escalateBackup}
          placeholder={labels.escalateBackupNone}
          options={options.members}
          defaultValue={defaults.escalateBackupUserId ?? ""}
        />
        <p className="text-muted mt-1 text-xs">{labels.escalateBackupHint}</p>
      </div>
      {kind === "MENU_MARGIN" ? (
        <div>
          <CheckboxField
            name="proposeRecipeChanges"
            label={labels.proposeRecipeChanges}
            defaultChecked={defaults.proposeRecipeChanges ?? true}
          />
          <p className="text-muted mt-1 text-xs">{labels.proposeRecipeChangesHint}</p>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          name="autonomy"
          label={labels.autonomy}
          options={options.autonomy}
          defaultValue={defaults.autonomy}
          required
        />
        <SelectField
          name="runHour"
          label={labels.runHour}
          options={options.hours}
          defaultValue={String(defaults.runHour)}
          required
        />
        <div className="sm:col-span-2">
          <CheckboxGroup
            name="runDays"
            legend={labels.runDays}
            options={options.weekdays}
            defaultValues={defaults.runDays.map(String)}
          />
        </div>
        {kind === "REPLENISHMENT" || kind === "FOOD_SAFETY" || kind === "WASTE_EXPIRY" ? (
          <details className="sm:col-span-2" data-testid="extra-run-hours">
            <summary className="cursor-pointer text-sm font-medium">{labels.extraRunHours}</summary>
            <p className="text-muted mt-1 text-xs">{labels.extraRunHoursHint}</p>
            <div className="mt-2">
              <CheckboxGroup
                name="extraRunHours"
                legend={labels.extraRunHours}
                options={options.hours}
                defaultValues={(defaults.extraRunHours ?? []).map(String)}
              />
            </div>
          </details>
        ) : null}
        {kind === "REPLENISHMENT" ? (
          <>
            <SelectField
              name="basis"
              label={labels.basis}
              options={options.bases}
              defaultValue={defaults.basis}
            />
            <TextField
              name="forecastErrorPercent"
              label={labels.forecastErrorPercent}
              defaultValue={String(defaults.forecastErrorPercent ?? 50)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "INVOICE_MATCHING" ? (
          <>
            <TextField
              name="minCreditAmount"
              label={labels.minCreditAmount}
              defaultValue={defaults.minCreditAmount ?? "0"}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="uninvoicedAfterDays"
              label={labels.uninvoicedAfterDays}
              defaultValue={String(defaults.uninvoicedAfterDays ?? 14)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="photoDraftDays"
              label={labels.photoDraftDays}
              defaultValue={String(defaults.photoDraftDays ?? 3)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="priceListTolerancePercent"
              label={labels.priceListTolerancePercent}
              defaultValue={String(defaults.priceListTolerancePercent ?? 2)}
              inputMode="decimal"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "FOOD_SAFETY" ? (
          <>
            <TextField
              name="complianceBelowPercent"
              label={labels.complianceBelowPercent}
              defaultValue={String(defaults.complianceBelowPercent ?? 80)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="expiringWithinDays"
              label={labels.expiringWithinDays}
              defaultValue={String(defaults.expiringWithinDays ?? 2)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="readingsPerDay"
              label={labels.readingsPerDay}
              defaultValue={String(defaults.readingsPerDay ?? 2)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "ALLERGEN_LABELS" ? (
          <CheckboxField
            name="reportUnknown"
            label={labels.reportUnknown}
            defaultChecked={defaults.reportUnknown ?? true}
          />
        ) : null}
        {kind === "USAGE_VARIANCE" ? (
          <>
            <TextField
              name="periodDays"
              label={labels.periodDays}
              defaultValue={String(defaults.periodDays ?? 7)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="variancePercent"
              label={labels.variancePercent}
              defaultValue={String(defaults.variancePercent ?? 10)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="minValue"
              label={labels.minValue}
              defaultValue={defaults.minValue ?? "0"}
              inputMode="decimal"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "UTILITIES" ? (
          <>
            <TextField
              name="maxSharePercent"
              label={labels.maxSharePercent}
              defaultValue={String(defaults.maxSharePercent ?? 6)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="risePercent"
              label={labels.risePercent}
              defaultValue={String(defaults.risePercent ?? 20)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="meterSpikePercent"
              label={labels.meterSpikePercent}
              defaultValue={String(defaults.meterSpikePercent ?? 30)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "PEOPLE_COMPLIANCE" ? (
          <>
            <TextField
              name="withinDays"
              label={labels.withinDays}
              defaultValue={String(defaults.withinDays ?? 30)}
              inputMode="numeric"
              dir="ltr"
            />
            <CheckboxField
              name="includeTraining"
              label={labels.includeTraining}
              defaultChecked={defaults.includeTraining ?? true}
            />
          </>
        ) : null}
        {kind === "SOLD_OUT" ? (
          <>
            <TextField
              name="minUnits"
              label={labels.minUnits}
              defaultValue={String(defaults.minUnits ?? 1)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="backUnits"
              label={labels.backUnits}
              defaultValue={String(defaults.backUnits ?? 3)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="showLeftBelow"
              label={labels.showLeftBelow}
              defaultValue={String(defaults.showLeftBelow ?? 5)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "PREP_PLANNING" ? (
          <>
            <TextField
              name="coverDays"
              label={labels.coverDays}
              defaultValue={String(defaults.coverDays ?? 2)}
              inputMode="numeric"
              dir="ltr"
            />
            <CheckboxField
              name="useForecast"
              label={labels.useForecast}
              defaultChecked={defaults.useForecast ?? true}
            />
          </>
        ) : null}
        {kind === "SUPPLIER_DELIVERY" ? (
          <>
            <TextField
              name="periodDays"
              label={labels.periodDays}
              defaultValue={String(defaults.periodDays ?? 30)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="minReceipts"
              label={labels.minReceipts}
              defaultValue={String(defaults.minReceipts ?? 3)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="onTimePercent"
              label={labels.onTimePercent}
              defaultValue={String(defaults.onTimePercent ?? 90)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="fillPercent"
              label={labels.fillPercent}
              defaultValue={String(defaults.fillPercent ?? 95)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="rejectPercent"
              label={labels.rejectPercent}
              defaultValue={String(defaults.rejectPercent ?? 5)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="overdueDays"
              label={labels.overdueDays}
              defaultValue={String(defaults.overdueDays ?? 1)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="leadTimeGapDays"
              label={labels.leadTimeGapDays}
              defaultValue={String(defaults.leadTimeGapDays ?? 1)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "GO_LIVE" ? (
          <>
            <CheckboxField
              name="checkEmployees"
              label={labels.checkEmployees}
              defaultChecked={defaults.checkEmployees ?? true}
            />
            <CheckboxField
              name="checkFoodSafety"
              label={labels.checkFoodSafety}
              defaultChecked={defaults.checkFoodSafety ?? true}
            />
            <CheckboxField
              name="checkBusinessCustomers"
              label={labels.checkBusinessCustomers}
              defaultChecked={defaults.checkBusinessCustomers ?? false}
            />
          </>
        ) : null}
        {kind === "MASTER_DATA" ? (
          <>
            <CheckboxField
              name="checkAllergens"
              label={labels.checkAllergens}
              defaultChecked={defaults.checkAllergens ?? true}
            />
            <CheckboxField
              name="proposeDuplicates"
              label={labels.proposeDuplicates}
              defaultChecked={defaults.proposeDuplicates ?? true}
            />
          </>
        ) : null}
        {kind === "DELIVERY_PAYOUTS" ? (
          <>
            <TextField
              name="lookbackDays"
              label={labels.lookbackDays}
              defaultValue={String(defaults.lookbackDays ?? 60)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="minClaimAmount"
              label={labels.minClaimAmount}
              defaultValue={defaults.minClaimAmount ?? "1"}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="agreedCommissionPercent"
              label={labels.agreedCommissionPercent}
              defaultValue={
                defaults.agreedCommissionPercent === null ||
                defaults.agreedCommissionPercent === undefined
                  ? ""
                  : String(defaults.agreedCommissionPercent)
              }
              inputMode="decimal"
              dir="ltr"
            />
            {options.deliveryConnectors.length ? (
              <details className="sm:col-span-2" data-testid="connector-rates">
                <summary className="cursor-pointer text-sm font-medium">
                  {labels.connectorRatesTitle}
                </summary>
                <p className="text-muted mt-1 text-xs">{labels.connectorRatesHint}</p>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  {options.deliveryConnectors.map((c) => (
                    <TextField
                      key={c.value}
                      name={`connectorRate_${c.value}`}
                      label={c.label}
                      defaultValue={String(
                        defaults.connectorRates?.find((r) => r.connectorId === c.value)
                          ?.agreedCommissionPercent ?? "",
                      )}
                      inputMode="decimal"
                      dir="ltr"
                    />
                  ))}
                </div>
              </details>
            ) : null}
          </>
        ) : null}
        {kind === "WIN_BACK" ? (
          <>
            <TextField
              name="lapsedDays"
              label={labels.lapsedDays}
              defaultValue={String(defaults.lapsedDays ?? 45)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="lostDays"
              label={labels.lostDays}
              defaultValue={String(defaults.lostDays ?? 180)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="minOrders"
              label={labels.minOrders}
              defaultValue={String(defaults.minOrders ?? 3)}
              inputMode="numeric"
              dir="ltr"
            />
            <SelectField
              name="channel"
              label={labels.channel}
              options={["SMS", "WHATSAPP", "EMAIL"].map((c) => ({ value: c, label: c }))}
              defaultValue={defaults.channel ?? "SMS"}
            />
            <TextField
              name="subject"
              label={labels.winBackSubject}
              defaultValue={defaults.subject ?? ""}
            />
            <label className="block text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">{labels.winBackMessage}</span>
              <textarea
                name="message"
                maxLength={2000}
                rows={3}
                defaultValue={defaults.message ?? ""}
                className="border-border bg-surface w-full rounded-lg border p-2"
              />
            </label>
            <p className="text-muted text-xs sm:col-span-2">{labels.winBackHint}</p>
          </>
        ) : null}
        {kind === "SUPPLIER_PRICES" ? (
          <>
            <TextField
              name="priceRisePercent"
              label={labels.priceRisePercent}
              defaultValue={String(defaults.priceRisePercent ?? 10)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="switchSavingPercent"
              label={labels.switchSavingPercent}
              defaultValue={String(defaults.switchSavingPercent ?? 5)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="rfqRisePercent"
              label={labels.rfqRisePercent}
              defaultValue={String(defaults.rfqRisePercent ?? 15)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="priceAgeDays"
              label={labels.priceAgeDays}
              defaultValue={String(defaults.priceAgeDays ?? 90)}
              inputMode="numeric"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "LABOUR_SALES" ? (
          <>
            <TextField
              name="labourTargetPercent"
              label={labels.labourTargetPercent}
              defaultValue={
                defaults.labourTargetPercent === null || defaults.labourTargetPercent === undefined
                  ? ""
                  : String(defaults.labourTargetPercent)
              }
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="minSalesPerLabourHour"
              label={labels.minSalesPerLabourHour}
              defaultValue={defaults.minSalesPerLabourHour ?? ""}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="maxSalesPerLabourHour"
              label={labels.maxSalesPerLabourHour}
              defaultValue={defaults.maxSalesPerLabourHour ?? ""}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="weeks"
              label={labels.labourWeeks}
              defaultValue={String(defaults.weeks ?? 4)}
              inputMode="numeric"
              dir="ltr"
            />
            <CheckboxField
              name="draftRoster"
              label={labels.draftRoster}
              defaultChecked={defaults.draftRoster ?? false}
            />
            <p className="text-muted text-xs sm:col-span-2">{labels.labourTargetsHint}</p>
          </>
        ) : null}
        {kind === "WASTE_EXPIRY" ? (
          <>
            <TextField
              name="horizonDays"
              label={labels.horizonDays}
              defaultValue={String(defaults.horizonDays ?? 7)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="usageDays"
              label={labels.usageDays}
              defaultValue={String(defaults.usageDays ?? 28)}
              inputMode="numeric"
              dir="ltr"
            />
            <TextField
              name="wasteIncreasePercent"
              label={labels.wasteIncreasePercent}
              defaultValue={String(defaults.wasteIncreasePercent ?? 100)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="minWasteValue"
              label={labels.minWasteValue}
              defaultValue={defaults.minWasteValue ?? "0"}
              inputMode="decimal"
              dir="ltr"
            />
          </>
        ) : null}
        {kind === "MENU_MARGIN" ? (
          <TextField
            name="effectiveInDays"
            label={labels.effectiveInDays}
            defaultValue={String(defaults.effectiveInDays ?? 1)}
            inputMode="numeric"
            dir="ltr"
          />
        ) : null}
        {kind === "DAILY_CLOSE" ? (
          <>
            <TextField
              name="cashTolerance"
              label={labels.cashTolerance}
              defaultValue={defaults.cashTolerance}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="voidAlertPercent"
              label={labels.voidAlertPercent}
              defaultValue={String(defaults.voidAlertPercent ?? 5)}
              inputMode="decimal"
              dir="ltr"
            />
            <TextField
              name="salesDropPercent"
              label={labels.salesDropPercent}
              defaultValue={String(defaults.salesDropPercent ?? 30)}
              inputMode="decimal"
              dir="ltr"
            />
          </>
        ) : null}
      </div>
      {options.autonomy.some((o) => o.value === "ACT") ? (
        <fieldset className="border-border space-y-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">{labels.limitsTitle}</legend>
          <p className="text-muted text-xs">{labels.limitsHint}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {kind === "REPLENISHMENT" ? (
              <>
                <TextField
                  name="maxOrderAmount"
                  label={labels.maxOrderAmount}
                  defaultValue={defaults.maxOrderAmount ?? "0"}
                  inputMode="decimal"
                  dir="ltr"
                />
                <TextField
                  name="maxDailyAmount"
                  label={labels.maxDailyAmount}
                  defaultValue={defaults.maxDailyAmount ?? "0"}
                  inputMode="decimal"
                  dir="ltr"
                />
              </>
            ) : null}
            {kind === "MENU_MARGIN" ? (
              <TextField
                name="maxIncreasePercent"
                label={labels.maxIncreasePercent}
                defaultValue={String(defaults.maxIncreasePercent ?? 5)}
                inputMode="decimal"
                dir="ltr"
              />
            ) : null}
            {kind === "WASTE_EXPIRY" ? (
              <TextField
                name="maxTransferValue"
                label={labels.maxTransferValue}
                defaultValue={defaults.maxTransferValue ?? "0"}
                inputMode="decimal"
                dir="ltr"
              />
            ) : null}
            {kind === "DAILY_CLOSE" ? (
              <TextField
                name="holdAfterHours"
                label={labels.holdAfterHours}
                defaultValue={String(defaults.holdAfterHours ?? 0)}
                inputMode="numeric"
                dir="ltr"
              />
            ) : null}
            {kind === "INVOICE_MATCHING" ? (
              <TextField
                name="maxCreditAmount"
                label={labels.maxCreditAmount}
                defaultValue={defaults.maxCreditAmount ?? "0"}
                inputMode="decimal"
                dir="ltr"
              />
            ) : null}
            {kind === "SUPPLIER_PRICES" ? (
              <TextField
                name="actSavingPercent"
                label={labels.actSavingPercent}
                defaultValue={String(defaults.actSavingPercent ?? 10)}
                inputMode="decimal"
                dir="ltr"
              />
            ) : null}
            {kind === "FOOD_SAFETY" ||
            kind === "MENU_MARGIN" ||
            kind === "INVOICE_MATCHING" ||
            kind === "DAILY_CLOSE" ||
            kind === "ALLERGEN_LABELS" ||
            kind === "PREP_PLANNING" ||
            kind === "SOLD_OUT" ||
            kind === "WASTE_EXPIRY" ||
            kind === "SUPPLIER_PRICES" ? (
              <TextField
                name="maxActionsPerRun"
                label={labels.maxActionsPerRun}
                defaultValue={String(defaults.maxActionsPerRun ?? 3)}
                inputMode="numeric"
                dir="ltr"
              />
            ) : null}
            <TextField
              name="holdHours"
              label={labels.holdHours}
              defaultValue={String(defaults.holdHours ?? 4)}
              inputMode="numeric"
              dir="ltr"
            />
          </div>
          {kind === "REPLENISHMENT" && options.suppliers.length ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                {labels.supplierLimitsTitle}
              </summary>
              <p className="text-muted mt-1 text-xs">{labels.supplierLimitsHint}</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                {options.suppliers.map((s) => (
                  <TextField
                    key={s.value}
                    name={`supplierLimit_${s.value}`}
                    label={s.label}
                    defaultValue={
                      defaults.supplierLimits?.find((l) => l.supplierId === s.value)
                        ?.maxOrderAmount ?? ""
                    }
                    inputMode="decimal"
                    dir="ltr"
                  />
                ))}
              </div>
            </details>
          ) : null}
          {kind === "REPLENISHMENT" && options.warehouses.length ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                {labels.warehouseLimitsTitle}
              </summary>
              <p className="text-muted mt-1 text-xs">{labels.warehouseLimitsHint}</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                {options.warehouses.map((w) => (
                  <TextField
                    key={w.value}
                    name={`warehouseLimit_${w.value}`}
                    label={w.label}
                    defaultValue={
                      defaults.warehouseLimits?.find((l) => l.warehouseId === w.value)
                        ?.maxOrderAmount ?? ""
                    }
                    inputMode="decimal"
                    dir="ltr"
                  />
                ))}
              </div>
            </details>
          ) : null}
        </fieldset>
      ) : null}
      {kind === "REPLENISHMENT" && options.warehouses.length ? (
        <div>
          <CheckboxGroup
            name="warehouseIds"
            legend={labels.warehouses}
            options={options.warehouses}
            defaultValues={defaults.warehouseIds}
          />
          <p className="text-muted mt-1 text-xs">{labels.warehousesHint}</p>
        </div>
      ) : null}
      {kind === "WASTE_EXPIRY" && options.stockWarehouses.length ? (
        <div>
          <CheckboxGroup
            name="warehouseIds"
            legend={labels.warehouses}
            options={options.stockWarehouses}
            defaultValues={defaults.warehouseIds}
          />
          <p className="text-muted mt-1 text-xs">{labels.stockWarehousesHint}</p>
        </div>
      ) : null}
      {(kind === "DAILY_CLOSE" || kind === "FOOD_SAFETY" || kind === "LABOUR_SALES") &&
      options.branches.length ? (
        <div>
          <CheckboxGroup
            name="branchIds"
            legend={labels.branches}
            options={options.branches}
            defaultValues={defaults.branchIds}
          />
          <p className="text-muted mt-1 text-xs">{labels.branchesHint}</p>
        </div>
      ) : null}
      {(kind === "DAILY_CLOSE" || kind === "FOOD_SAFETY" || kind === "LABOUR_SALES") &&
      options.branches.length ? (
        <details data-testid="branch-overrides">
          <summary className="cursor-pointer text-sm font-medium">
            {labels.branchOverridesTitle}
          </summary>
          <p className="text-muted mt-1 text-xs">{labels.branchOverridesHint}</p>
          <div className="mt-2 space-y-3">
            {options.branches.map((b) => {
              const own = defaults.branchOverrides?.find((o) => o.branchId === b.value);
              return (
                <fieldset key={b.value} className="border-border rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium">{b.label}</legend>
                  <CheckboxField
                    name={`bo_${b.value}_off`}
                    label={labels.branchOff}
                    defaultChecked={own?.off ?? false}
                  />
                  <div className="mt-2 grid gap-3 sm:grid-cols-3">
                    {OVERRIDE_FIELDS[kind].map((f) => (
                      <TextField
                        key={f}
                        name={`bo_${b.value}_${f}`}
                        label={labels[f]}
                        defaultValue={own?.[f] === undefined ? "" : String(own[f])}
                        inputMode="decimal"
                        dir="ltr"
                      />
                    ))}
                    {/* Its own run hour, in the branch's time zone (ADR-208). */}
                    <SelectField
                      name={`bo_${b.value}_runHour`}
                      label={labels.branchRunHour}
                      placeholder={labels.branchRunHourNone}
                      options={options.hours}
                      defaultValue={own?.runHour === undefined ? "" : String(own.runHour)}
                    />
                  </div>
                </fieldset>
              );
            })}
          </div>
        </details>
      ) : null}
    </ActionForm>
  );
}
