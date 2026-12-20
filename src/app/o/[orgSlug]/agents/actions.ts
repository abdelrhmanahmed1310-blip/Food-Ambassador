"use server";

import { archiveDuplicates } from "@/modules/agents/duplicates";
import { redirect } from "next/navigation";
import { OVERRIDE_FIELDS } from "@/modules/agents/branch-plans";
import { applyLimitSuggestion } from "@/modules/agents/limit-suggestions";
import { getTranslations } from "next-intl/server";
import { agentReadiness } from "@/modules/agents/readiness";
import type { ActionState } from "@/components/forms/action-state";
import type { AgentKindCode } from "@/modules/agents/rules";
import {
  decideProposal,
  explainAgentRun,
  followUpFromInvestigation,
  investigateAgentFinding,
  liftProposalPause,
  runAgentNow,
  setAgentActionsPaused,
  setAgentRetention,
  setAgentWeekStart,
  setAgentNotifyHours,
  setAgentRemindersPause,
  setAgentNoteTemplates,
  stopScheduledAction,
  addProposalComment,
  updateAgent,
} from "@/modules/agents/service";
import { changeAgentTrust } from "@/modules/agents/trust";
import { dropProposalLine, liftLinePause } from "@/modules/agents/line-drops";
import { tenantMutation } from "@/server/actions/tenant";
import { setValueTargets } from "@/modules/agents/value-targets";
import { undoAgentChange } from "@/modules/agents/changelog";
import { TARGET_AGENTS } from "@/modules/agents/value-rules";
import {
  assignProposals,
  decideProposals,
  snoozeProposals,
  stopScheduledActions,
} from "@/modules/agents/bulk";
import { snoozeProposal } from "@/modules/agents/snooze";
import { assignProposal } from "@/modules/agents/assign";
import { deleteInboxView, saveInboxView } from "@/modules/agents/inbox-views";

type S = ActionState;

/** Agent settings from the form (ADR-140). */
export async function saveAgentAction(
  orgSlug: string,
  kind: AgentKindCode,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("common");
  const v = (k: string) => String(formData.get(k) ?? "");
  // A branch's own settings (ADR-190): off, or thresholds typed for it; blank keeps the organization's.
  const branchOverrides = (fields: readonly string[]) => {
    const ids = new Set(
      [...formData.keys()].flatMap((k) => {
        const m = /^bo_([0-9a-f-]{36})_/i.exec(k);
        return m ? [m[1]] : [];
      }),
    );
    return [...ids].flatMap((id) => {
      const off = formData.get(`bo_${id}_off`) === "on";
      const own = Object.fromEntries(
        [...fields, "runHour"].flatMap((f) => {
          const val = String(formData.get(`bo_${id}_${f}`) ?? "").trim();
          return val ? [[f, val]] : [];
        }),
      );
      return off || Object.keys(own).length ? [{ branchId: id, off, ...own }] : [];
    });
  };
  const SETTINGS: Record<AgentKindCode, () => Record<string, unknown>> = {
    REPLENISHMENT: () => ({
      warehouseIds: formData.getAll("warehouseIds").map(String),
      basis: v("basis") || "MIN_MAX",
      forecastErrorPercent: v("forecastErrorPercent") || "50",
      maxOrderAmount: v("maxOrderAmount") || "0",
      maxDailyAmount: v("maxDailyAmount") || "0",
      // A per-order amount per supplier; empty uses the general one (ADR-171).
      supplierLimits: [...formData.entries()].flatMap(([k, val]) =>
        k.startsWith("supplierLimit_") && String(val).trim() !== ""
          ? [{ supplierId: k.slice("supplierLimit_".length), maxOrderAmount: String(val).trim() }]
          : [],
      ),
      // A per-order cap per warehouse; empty for none (ADR-174).
      warehouseLimits: [...formData.entries()].flatMap(([k, val]) =>
        k.startsWith("warehouseLimit_") && String(val).trim() !== ""
          ? [{ warehouseId: k.slice("warehouseLimit_".length), maxOrderAmount: String(val).trim() }]
          : [],
      ),
      holdHours: v("holdHours") || "4",
    }),
    DAILY_CLOSE: () => ({
      branchIds: formData.getAll("branchIds").map(String),
      cashTolerance: v("cashTolerance") || "0",
      voidAlertPercent: v("voidAlertPercent") || "5",
      salesDropPercent: v("salesDropPercent") || "30",
      branchOverrides: branchOverrides(OVERRIDE_FIELDS.DAILY_CLOSE),
      holdAfterHours: v("holdAfterHours") || "0",
      maxActionsPerRun: v("maxActionsPerRun") || "3",
      holdHours: v("holdHours") || "1",
    }),
    INVOICE_MATCHING: () => ({
      minCreditAmount: v("minCreditAmount") || "0",
      uninvoicedAfterDays: v("uninvoicedAfterDays") || "14",
      photoDraftDays: v("photoDraftDays") || "3",
      priceListTolerancePercent: v("priceListTolerancePercent") || "2",
      maxCreditAmount: v("maxCreditAmount") || "0",
      maxActionsPerRun: v("maxActionsPerRun") || "3",
      holdHours: v("holdHours") || "24",
    }),
    FOOD_SAFETY: () => ({
      branchIds: formData.getAll("branchIds").map(String),
      complianceBelowPercent: v("complianceBelowPercent") || "80",
      expiringWithinDays: v("expiringWithinDays") || "2",
      readingsPerDay: v("readingsPerDay") || "2",
      branchOverrides: branchOverrides(OVERRIDE_FIELDS.FOOD_SAFETY),
      maxActionsPerRun: v("maxActionsPerRun") || "3",
      holdHours: v("holdHours") || "4",
    }),
    USAGE_VARIANCE: () => ({
      periodDays: v("periodDays") || "7",
      variancePercent: v("variancePercent") || "10",
      minValue: v("minValue") || "0",
    }),
    UTILITIES: () => ({
      maxSharePercent: v("maxSharePercent") || "6",
      risePercent: v("risePercent") || "20",
      meterSpikePercent: v("meterSpikePercent") || "30",
    }),
    PEOPLE_COMPLIANCE: () => ({
      withinDays: v("withinDays") || "30",
      includeTraining: formData.get("includeTraining") === "on",
    }),
    SOLD_OUT: () => ({
      minUnits: v("minUnits") || "1",
      backUnits: v("backUnits") || "3",
      showLeftBelow: v("showLeftBelow") || "0",
      maxActionsPerRun: v("maxActionsPerRun") || "0",
      holdHours: v("holdHours") || "0",
    }),
    PREP_PLANNING: () => ({
      coverDays: v("coverDays") || "2",
      useForecast: formData.get("useForecast") === "on",
      maxActionsPerRun: v("maxActionsPerRun") || "0",
      holdHours: v("holdHours") || "2",
    }),
    SUPPLIER_DELIVERY: () => ({
      periodDays: v("periodDays") || "30",
      minReceipts: v("minReceipts") || "3",
      onTimePercent: v("onTimePercent") || "90",
      fillPercent: v("fillPercent") || "95",
      rejectPercent: v("rejectPercent") || "5",
      overdueDays: v("overdueDays") || "1",
      leadTimeGapDays: v("leadTimeGapDays") || "1",
    }),
    GO_LIVE: () => ({
      checkEmployees: formData.get("checkEmployees") === "on",
      checkFoodSafety: formData.get("checkFoodSafety") === "on",
      checkBusinessCustomers: formData.get("checkBusinessCustomers") === "on",
    }),
    MASTER_DATA: () => ({
      checkAllergens: formData.get("checkAllergens") === "on",
      proposeDuplicates: formData.get("proposeDuplicates") === "on",
    }),
    ALLERGEN_LABELS: () => ({
      reportUnknown: formData.get("reportUnknown") === "on",
      maxActionsPerRun: v("maxActionsPerRun") || "0",
      holdHours: v("holdHours") || "4",
    }),
    DELIVERY_PAYOUTS: () => ({
      lookbackDays: v("lookbackDays") || "60",
      minClaimAmount: v("minClaimAmount") || "1",
      agreedCommissionPercent: v("agreedCommissionPercent"),
      // A platform's own agreed rate; empty uses the general one (ADR-207).
      connectorRates: [...formData.entries()].flatMap(([k, val]) =>
        k.startsWith("connectorRate_") && String(val).trim() !== ""
          ? [
              {
                connectorId: k.slice("connectorRate_".length),
                agreedCommissionPercent: String(val).trim(),
              },
            ]
          : [],
      ),
    }),
    WIN_BACK: () => ({
      lapsedDays: v("lapsedDays") || "45",
      lostDays: v("lostDays") || "180",
      minOrders: v("minOrders") || "3",
      channel: v("channel") || "SMS",
      message: v("message"),
      subject: v("subject"),
    }),
    SUPPLIER_PRICES: () => ({
      priceRisePercent: v("priceRisePercent") || "10",
      switchSavingPercent: v("switchSavingPercent") || "5",
      rfqRisePercent: v("rfqRisePercent") || "0",
      priceAgeDays: v("priceAgeDays") || "90",
      actSavingPercent: v("actSavingPercent") || "10",
      maxActionsPerRun: v("maxActionsPerRun") || "1",
      holdHours: v("holdHours") || "24",
    }),
    LABOUR_SALES: () => ({
      branchIds: formData.getAll("branchIds").map(String),
      labourTargetPercent: v("labourTargetPercent"),
      minSalesPerLabourHour: v("minSalesPerLabourHour"),
      maxSalesPerLabourHour: v("maxSalesPerLabourHour"),
      weeks: v("weeks") || "4",
      draftRoster: formData.get("draftRoster") === "on",
      branchOverrides: branchOverrides(OVERRIDE_FIELDS.LABOUR_SALES),
    }),
    WASTE_EXPIRY: () => ({
      warehouseIds: formData.getAll("warehouseIds").map(String),
      horizonDays: v("horizonDays") || "7",
      usageDays: v("usageDays") || "28",
      wasteIncreasePercent: v("wasteIncreasePercent") || "100",
      minWasteValue: v("minWasteValue") || "0",
      maxTransferValue: v("maxTransferValue") || "0",
      maxActionsPerRun: v("maxActionsPerRun") || "3",
      holdHours: v("holdHours") || "4",
    }),
    MENU_MARGIN: () => ({
      effectiveInDays: v("effectiveInDays") || "1",
      maxIncreasePercent: v("maxIncreasePercent") || "5",
      maxActionsPerRun: v("maxActionsPerRun") || "3",
      holdHours: v("holdHours") || "24",
      proposeRecipeChanges: formData.get("proposeRecipeChanges") === "on",
    }),
  };
  const settings = {
    ...SETTINGS[kind](),
    investigateCritical: formData.get("investigateCritical") === "on",
    // Proposals left waiting (ADR-217).
    escalateAfterHours: v("escalateAfterHours") || "24",
    expireAfterDays: v("expireAfterDays") || "0",
    escalateBackupUserId: v("escalateBackupUserId"),
  };
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await updateAgent(ctx, kind, {
      enabled: formData.get("enabled") === "on",
      autonomy: v("autonomy"),
      runHour: v("runHour"),
      runDays: formData.getAll("runDays").map(String),
      extraRunHours: formData.getAll("extraRunHours").map(String),
      settings,
    });
    // Switched on before it has what it needs: say so on save (ADR-244).
    if (formData.get("enabled") === "on") {
      const setup = (await agentReadiness(ctx)).find((r) => r.kind === kind);
      const missing = setup?.checks.filter((c) => c.required && !c.ok) ?? [];
      if (missing.length) {
        const ta = await getTranslations("agents");
        return {
          message: ta("savedNeedsSetup", {
            missing: missing.map((c) => ta(`setupChecks.${c.key}.label`)).join(", "),
          }),
        };
      }
    }
    return { message: t("savedSuccessfully") };
  });
}

export async function runAgentNowAction(
  orgSlug: string,
  kind: AgentKindCode,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await runAgentNow(ctx, kind);
    return r.status === "SUCCEEDED"
      ? { message: t("ranOk") }
      : { ok: false, formError: t("ranFailed", { error: r.error ?? "" }) };
  });
}

export async function decideProposalAction(
  orgSlug: string,
  proposalId: string,
  decision: "APPROVE" | "REJECT",
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await decideProposal(ctx, proposalId, {
      decision,
      note: String(formData.get("note") ?? "") || undefined,
      reason: decision === "REJECT" ? String(formData.get("reason") ?? "") || undefined : undefined,
    });
    return {
      message:
        decision === "REJECT"
          ? t("rejected")
          : r.createdOrders.length
            ? t("approvedDrafts", { count: r.createdOrders.length })
            : t("approvedSubmitted"),
    };
  });
}

/** The inbox filters to return to (ADR-222): only agent, kind and branch, as given. */
function inboxFilters(formData: FormData) {
  const given = new URLSearchParams(String(formData.get("back") ?? ""));
  const kept = new URLSearchParams();
  for (const k of ["agent", "kind", "branch", "mine"]) {
    const v = given.get(k);
    if (v && /^[A-Za-z0-9_-]{1,64}$/.test(v)) kept.set(k, v);
  }
  const q = kept.toString();
  return q ? `&${q}` : "";
}

/**
 * Decide the ticked proposals of one kind together (ADR-219). The inbox is
 * shown again with the outcome, since the decided ones (and maybe the form)
 * leave the list.
 */
export async function decideProposalsAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("agents");
  const ids = formData.getAll("ids").map(String);
  if (ids.length === 0) return { ...previous, ok: false, formError: t("bulkNoneSelected") };
  const decision = String(formData.get("decision") ?? "");
  // Handing them on to a teammate instead (ADR-226).
  if (decision === "HAND_ON") {
    const userId = String(formData.get("assignee") ?? "");
    if (!userId) return { ...previous, ok: false, formError: t("bulkAssigneePick") };
    let handed = { handed: 0, failed: 0 };
    const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
      const r = await assignProposals(ctx, { ids, userId });
      handed = { handed: r.handed.length, failed: r.failed.length };
    });
    if (state.ok)
      redirect(
        `/o/${orgSlug}/agents/inbox?handed=${handed.handed}&failed=${handed.failed}${inboxFilters(formData)}`,
      );
    return state;
  }
  // Snoozing them for a while instead (ADR-239).
  if (decision === "SNOOZE") {
    const until = String(formData.get("snoozeUntil") ?? "");
    let snoozed = { snoozed: 0, failed: 0 };
    const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
      const r = await snoozeProposals(ctx, {
        ids,
        ...(until ? { until } : { days: formData.get("snoozeDays") ?? "" }),
      });
      snoozed = { snoozed: r.snoozed.length, failed: r.failed.length };
    });
    if (state.ok)
      redirect(
        `/o/${orgSlug}/agents/inbox?snoozedMany=${snoozed.snoozed}&failed=${snoozed.failed}${inboxFilters(formData)}`,
      );
    return state;
  }
  if (decision !== "APPROVE" && decision !== "REJECT")
    return { ...previous, ok: false, formError: t("bulkDecisionPick") };
  let outcome = { decided: 0, failed: 0 };
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await decideProposals(ctx, {
      ids,
      decision,
      note: String(formData.get("note") ?? "") || undefined,
      reason: decision === "REJECT" ? String(formData.get("reason") ?? "") || undefined : undefined,
    });
    outcome = { decided: r.decided.length, failed: r.failed.length };
  });
  if (state.ok)
    redirect(
      `/o/${orgSlug}/agents/inbox?decided=${outcome.decided}&decision=${decision}&failed=${outcome.failed}${inboxFilters(formData)}`,
    );
  return state;
}

/** Ask Claude to explain a run (again), in English and Arabic (ADR-141). */
export async function explainRunAction(
  orgSlug: string,
  runId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await explainAgentRun(ctx, runId);
    return r.explained ? { message: t("explained") } : { ok: false, formError: t("explainFailed") };
  });
}

/** Stop an action an agent scheduled; it goes back to the inbox (ADR-145). */
export async function stopActionAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await stopScheduledAction(ctx, proposalId);
    return { message: t("stopped") };
  });
}

/** Stop the ticked scheduled actions together (ADR-220). */
export async function stopActionsAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("agents");
  const ids = formData.getAll("ids").map(String);
  if (ids.length === 0) return { ...previous, ok: false, formError: t("bulkNoneSelectedStop") };
  let outcome = { stopped: 0, failed: 0 };
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await stopScheduledActions(ctx, { ids });
    outcome = { stopped: r.stopped.length, failed: r.failed.length };
  });
  if (state.ok)
    redirect(
      `/o/${orgSlug}/agents/inbox?status=SCHEDULED&stopped=${outcome.stopped}&failed=${outcome.failed}${inboxFilters(formData)}`,
    );
  return state;
}

/** Keep one product of a data-fix group and archive the others (ADR-250). */
export async function archiveDuplicatesAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await archiveDuplicates(ctx, proposalId, { keepId: formData.get("keepId") ?? "" });
    const archived = r.archived.join(", ") || "—";
    if (r.decided) return { message: t("mergeDone", { kept: r.kept, archived }) };
    return {
      message: t("mergePartial", {
        archived,
        inUse: r.stillInUse
          .map((u) => `${u.sku} (${u.blocks.map((b) => t(`mergeBlocks.${b}`)).join(", ")})`)
          .join("; "),
      }),
    };
  });
}

/** Snooze an open proposal for a few days, or wake it (ADR-221). */
export async function snoozeProposalAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    // A chosen day wins over the day count (ADR-231).
    const until = String(formData.get("until") ?? "");
    const r = await snoozeProposal(
      ctx,
      proposalId,
      until ? { until } : { days: formData.get("days") ?? "" },
    );
    return { message: t(r.snoozedUntil ? "snoozedDone" : "wokenDone") };
  });
}

/** Hand an open proposal to a teammate, or back to no one (ADR-224). */
export async function assignProposalAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await assignProposal(ctx, proposalId, { userId: formData.get("userId") ?? "" });
    return { message: t(r.assignedToUserId ? "assignedDone" : "unassignedDone") };
  });
}

/** Save the inbox filters in force under a name (ADR-227). */
export async function saveInboxViewAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("agents");
  const v = (k: string) => String(formData.get(k) ?? "");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await saveInboxView(ctx, {
      name: v("name"),
      agent: v("agent"),
      kind: v("kind"),
      branch: v("branch"),
      mine: v("mine"),
    });
    return { message: t("viewSaved") };
  });
}

/** Remove a saved inbox view (ADR-227). */
export async function deleteInboxViewAction(
  orgSlug: string,
  viewId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await deleteInboxView(ctx, viewId);
    return { message: t("viewDeleted") };
  });
}

/** A note on a proposal (ADR-194). */
export async function commentAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    // A typed note, or else the quick note picked (ADR-198).
    const typed = String(formData.get("text") ?? "").trim();
    await addProposalComment(ctx, proposalId, {
      text: typed || String(formData.get("quick") ?? ""),
      mentionUserId: String(formData.get("mentionUserId") ?? ""),
    });
    return { message: t("commentAdded") };
  });
}

/** The kill switch for every agent action (ADR-145). */
export async function setActionsPausedAction(
  orgSlug: string,
  paused: boolean,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentActionsPaused(ctx, paused);
    return { message: t(paused ? "paused" : "resumed") };
  });
}

/** Ask Claude to investigate one finding (ADR-148). */
export async function investigateAction(
  orgSlug: string,
  runId: string,
  findingIndex: number,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await investigateAgentFinding(ctx, runId, findingIndex);
    return r.status === "OK"
      ? { message: t("investigated") }
      : { ok: false, formError: t("investigationFailed", { error: r.error ?? "" }) };
  });
}

/** Put an investigation's next step in the inbox as a follow-up (ADR-149). */
export async function followUpAction(
  orgSlug: string,
  investigationId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await followUpFromInvestigation(ctx, investigationId);
    return { message: t("followUpAdded") };
  });
}

/** Let an agent act within limits from its record, or take it back to proposing (ADR-151). */
export async function changeTrustAction(
  orgSlug: string,
  kind: AgentKindCode,
  direction: "RAISE" | "LOWER",
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await changeAgentTrust(ctx, kind, {
      direction,
      recordRead: formData.get("recordRead") === "on",
    });
    return { message: t(direction === "RAISE" ? "trustRaised" : "trustLowered") };
  });
}

/** Let the agent propose a record again after rejections paused it (ADR-155). */
export async function liftPauseAction(
  orgSlug: string,
  proposalId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await liftProposalPause(ctx, proposalId);
    return { message: t("pauseLifted") };
  });
}

/** Drop one product from an order suggestion, with a reason (ADR-156). */
export async function dropLineAction(
  orgSlug: string,
  proposalId: string,
  sku: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await dropProposalLine(ctx, proposalId, {
      sku,
      reason: String(formData.get("reason") ?? "") || undefined,
      note: String(formData.get("note") ?? "") || undefined,
    });
    return { message: t("lineDropped") };
  });
}

/** Let the replenishment agent propose a product for a warehouse again (ADR-156). */
export async function liftLinePauseAction(
  orgSlug: string,
  warehouseId: string,
  productId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await liftLinePause(ctx, warehouseId, productId);
    return { message: t("pauseLifted") };
  });
}

/** The first day of the agents' week (ADR-173). */
export async function setWeekStartAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentWeekStart(ctx, String(formData.get("weekStart") ?? ""));
    return { message: t("savedSuccessfully") };
  });
}

/** Months of agent history kept (ADR-257). */
export async function setRetentionAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentRetention(ctx, String(formData.get("retentionMonths") ?? ""));
    return { message: t("savedSuccessfully") };
  });
}

/** Undo one saved change of an agent's setup (ADR-266). */
export async function undoAgentChangeAction(
  orgSlug: string,
  eventId: string,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await undoAgentChange(ctx, eventId);
    return { message: t("changeUndone") };
  });
}

/** Monthly value targets per agent (ADR-261). */
export async function setValueTargetsAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setValueTargets(
      ctx,
      Object.fromEntries(TARGET_AGENTS.map((a) => [a, String(formData.get(a) ?? "")])),
    );
    return { message: t("savedSuccessfully") };
  });
}

/** The hours agent notices go out (ADR-225). */
export async function setNotifyHoursAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentNotifyHours(ctx, {
      from: String(formData.get("notifyFrom") ?? ""),
      until: String(formData.get("notifyUntil") ?? ""),
    });
    return { message: t("savedSuccessfully") };
  });
}

/** Pause reminders and closing until a day, or resume them (ADR-236). */
export async function setRemindersPauseAction(
  orgSlug: string,
  resume: boolean,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentRemindersPause(ctx, { until: resume ? "" : String(formData.get("until") ?? "") });
    return { message: t(resume ? "remindersResumed" : "remindersPaused") };
  });
}

/** The organization's quick notes for agent proposals (ADR-198). */
export async function setNoteTemplatesAction(orgSlug: string, previous: S, formData: FormData) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setAgentNoteTemplates(ctx, String(formData.get("noteTemplates") ?? ""));
    return { message: t("savedSuccessfully") };
  });
}

/** Accept the limit suggested from approval history (ADR-176). */
export async function applyLimitAction(
  orgSlug: string,
  kind: AgentKindCode,
  previous: S,
  formData: FormData,
) {
  const t = await getTranslations("agents");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const s = await applyLimitSuggestion(ctx, kind);
    return { message: t("limitSuggestionApplied", { value: s.suggested }) };
  });
}
