import "server-only";
import { canRunPeopleCompliance, runPeopleCompliance } from "./people-compliance";
import { canRunUtilities, runUtilities } from "./utilities";
import { canRunUsageVariance, runUsageVariance } from "./usage-variance";
import { canRunGoLive, runGoLive } from "./go-live";
import { canRunSupplierDelivery, runSupplierDelivery } from "./supplier-delivery";
import { canRunPrepPlanning, runPrepPlanning } from "./prep-planning";
import { canRunSoldOut, runSoldOut } from "./sold-out";
import { setSoldOut } from "@/modules/menu/service";
import { setSupplierLeadTime } from "@/modules/procurement/suppliers";
import { addRfqLine, createRfq, inviteRfqSupplier } from "@/modules/procurement/rfqs";
import { addShift } from "@/modules/rosters/service";
import { createProductionOrder } from "@/modules/production/service";
import { canRunMasterData, runMasterData } from "./master-data";
import { outcomesInTx } from "./outcomes";
import {
  FOLLOW_UP_EXAMPLES,
  FOLLOW_UP_FIELDS,
  FOLLOW_UP_STEPS,
  PROPOSAL_CATALOG,
} from "./proposal-catalog";
import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import type { Prisma } from "@/generated/prisma/client";
import { accessibleScope, assertPermission, hasPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { featureOn } from "@/modules/features/access";
import { membersWithGrantsInTx, notifyInTx } from "@/modules/notifications/service";
import { cancelOrder, submitOrder } from "@/modules/procurement/orders";
import { holdShift } from "@/modules/pos/service";
import { createOrdersFromPlan } from "@/modules/procurement/reorder";
import { resolveTenantContext, type TenantContext } from "@/modules/tenancy/context";
import { withSystemTx, withTenantTx, type Tx } from "@/server/db/transactions";
import { reachBranchIdsInTx, runReachWhere } from "./reach";
import { runForReach } from "./reach-rules";
import { isRetryable } from "./retry-rules";
import { compareFindings } from "./run-compare-rules";
import { changedFields } from "./changelog-rules";
import {
  AppError,
  businessRuleViolation,
  forbidden,
  notFound,
  validationFailed,
} from "@/server/errors";
import { approveException } from "@/modules/invoices/service";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { zonedInstant } from "@/modules/pos/pickup-rules";
import { addRecipePrice, bulkReplaceIngredient } from "@/modules/recipes/menu";
import { recordUsage, usageLeft, withinLimit } from "@/modules/usage/service";
import { canRunDailyClose, runDailyClose } from "./daily-close";
import { canRunFoodSafety, runFoodSafety } from "./food-safety";
import { canRunInvoiceMatching, runInvoiceMatching } from "./invoice-matching";
import { canRunMenuMargin, runMenuMargin } from "./menu-margin";
import { canRunWasteExpiry, runWasteExpiry } from "./waste-expiry";
import { canRunLabourSales, runLabourSales } from "./labour";
import { canRunSupplierPrices, runSupplierPrices } from "./supplier-prices";
import { canRunWinBack, runWinBack } from "./win-back";
import { canRunDeliveryPayouts, runDeliveryPayouts } from "./delivery-payouts";
import { canRunAllergenLabels, runAllergenLabels } from "./allergen-labels";
import { generateLabel } from "@/modules/nutrition/service";
import { saveSegment } from "@/modules/crm/segments";
import { saveCampaign } from "@/modules/crm/campaigns";
import { setPreferredSupplier } from "@/modules/procurement/suppliers";
import { addShipmentLineInTx, createShipmentInTx } from "@/modules/inventory/shipments";
import {
  branchPlans,
  branchRunHours,
  isBranchAgent,
  mergeResults,
  scopedSettings,
  type RunScope,
} from "./branch-plans";
import {
  MAX_EXTRA_RUN_HOURS,
  dueSlot,
  mayRunSeveralTimes,
  runKey,
  runSlots,
} from "./schedule-rules";
import { CATCH_UP_DAYS, daysToCheck } from "./catch-up-rules";
import { WEEK_STARTS, isoWeekday } from "./digest-rules";
import { branchKeyOf, explainRun, explainRunForBranches, explainRunNow } from "./explain";
import { PAUSE_LOOKBACK_MS, PAUSING_REASONS, pausedUntil } from "./pause-rules";
import { investigateFinding, investigationsOf, type InvestigationResult } from "./investigate";
import { canUseAssistant } from "@/modules/assistant/service";
import { readExplanation } from "./explain-rules";
import { scrubPersonalData } from "@/modules/assistant/rules";
import { canRunReplenishment, runReplenishment, type NewProposal } from "./replenishment";
import {
  AGENT_AUTONOMY,
  AGENT_KINDS,
  PROPOSAL_KINDS,
  actionsWithinLimits,
  AUTONOMY_FOR,
  readSettings,
  REJECTION_REASONS,
  settingsSchema,
  type AgentKindCode,
  type Finding,
  type RejectionReason,
} from "./rules";

/**
 * Agents (DECISIONS.md ADR-140, AgaaS Phase 0). An agent is a background
 * worker that uses the app's own services — the same permission checks,
 * rules and audit as a person — with the access of the person who switched
 * it on. Phase 0 stops at drafts: an agent proposes or prepares; a person
 * approves before anything takes effect. Every run is recorded (what it
 * looked at, found and proposed, how many service calls and how long), and
 * every change it makes carries the run's request id ("agent-run:<id>") in
 * the audit log.
 */

type Json = Prisma.InputJsonValue;
const FEATURE = "agents.center";
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** Who can do each agent's work, and so lend it their access (ADR-140, ADR-142). */
const CAN_RUN: Record<AgentKindCode, (ctx: TenantContext) => boolean> = {
  REPLENISHMENT: canRunReplenishment,
  DAILY_CLOSE: canRunDailyClose,
  INVOICE_MATCHING: canRunInvoiceMatching,
  FOOD_SAFETY: canRunFoodSafety,
  MENU_MARGIN: canRunMenuMargin,
  WASTE_EXPIRY: canRunWasteExpiry,
  LABOUR_SALES: canRunLabourSales,
  SUPPLIER_PRICES: canRunSupplierPrices,
  WIN_BACK: canRunWinBack,
  DELIVERY_PAYOUTS: canRunDeliveryPayouts,
  ALLERGEN_LABELS: canRunAllergenLabels,
  MASTER_DATA: canRunMasterData,
  PEOPLE_COMPLIANCE: canRunPeopleCompliance,
  UTILITIES: canRunUtilities,
  USAGE_VARIANCE: canRunUsageVariance,
  GO_LIVE: canRunGoLive,
  SUPPLIER_DELIVERY: canRunSupplierDelivery,
  PREP_PLANNING: canRunPrepPlanning,
  SOLD_OUT: canRunSoldOut,
};
const canRun = (kind: AgentKindCode, ctx: TenantContext) => CAN_RUN[kind](ctx);
/** Whether this person can do the agent's work, and so lend it their access. */
export const canRunAgent = canRun;

/** Who sees an agent's runs: settings managers, and the people its work is for. */
export function canSeeKind(ctx: TenantContext, kind: AgentKindCode) {
  if (hasPermission(ctx.grants, "org.settings.manage")) return true;
  return canRun(kind, ctx);
}

export function canSeeAgents(ctx: TenantContext) {
  return AGENT_KINDS.some((k) => canSeeKind(ctx, k));
}

// ─── Settings ───

export async function listAgents(ctx: TenantContext) {
  assertPermission(ctx.grants, "org.settings.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    for (const kind of AGENT_KINDS)
      await tx.agent.upsert({
        where: { organizationId_kind: { organizationId: ctx.organizationId, kind } },
        create: { organizationId: ctx.organizationId, kind },
        update: {},
      });
    const agents = await tx.agent.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { kind: "asc" },
      include: {
        runs: { orderBy: { startedAt: "desc" }, take: 1 },
        _count: { select: { proposals: { where: { status: "OPEN" } } } },
      },
    });
    const runAs = await tx.user.findMany({
      where: { id: { in: agents.flatMap((a) => (a.runAsUserId ? [a.runAsUserId] : [])) } },
      select: { id: true, name: true },
    });
    return agents.map((a) => ({
      ...a,
      kind: a.kind as AgentKindCode,
      settings: readSettings(a.kind as AgentKindCode, a.settings),
      runAsName: runAs.find((u) => u.id === a.runAsUserId)?.name ?? null,
      lastRun: a.runs[0] ?? null,
      openProposals: a._count.proposals,
    }));
  });
}

const updateSchema = z.object({
  enabled: z.boolean(),
  autonomy: z.enum(AGENT_AUTONOMY, { error: "invalidOption" }),
  runHour: z.coerce.number().int().min(0).max(23, { error: "invalidHour" }),
  // The weekdays it runs on (ADR-157): at least one, ISO numbers.
  runDays: z
    .array(z.coerce.number().int().min(1).max(7))
    .min(1, { error: "required" })
    .max(7)
    .default([...ALL_DAYS])
    .transform((d) => [...new Set(d)].sort()),
  // More hours a day for the agents that may run several times (ADR-191).
  extraRunHours: z
    .array(z.coerce.number().int().min(0).max(23, { error: "invalidHour" }))
    .default([]),
  settings: z.record(z.string(), z.unknown()).default({}),
});

/**
 * Switch an agent on or off and set what it may do. Saving it switched on
 * makes it run with the access of the person saving, who must be able to do
 * its work themselves (order for a warehouse; see the POS).
 */
/** Whether the organization's plan grants this agent (ADR-327). */
export const agentInPlan = (ctx: TenantContext, kind: AgentKindCode) =>
  !(ctx.excludedAgents ?? []).includes(kind);
function assertInPlan(ctx: TenantContext, kind: AgentKindCode) {
  if (!agentInPlan(ctx, kind))
    throw businessRuleViolation("AGENT_NOT_IN_PLAN", "Your plan does not include this agent", {
      kind,
    });
}

export async function updateAgent(
  ctx: TenantContext,
  kind: AgentKindCode,
  raw: unknown,
  opts: { undoOf?: string } = {},
) {
  assertPermission(ctx.grants, "org.settings.manage");
  if (!AGENT_KINDS.includes(kind)) throw notFound("Agent");
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  if (parsed.data.enabled) assertInPlan(ctx, kind);
  const settings = settingsSchema(kind).safeParse(parsed.data.settings);
  if (!settings.success) throw validationFailed(settings.error);
  const input = parsed.data;
  // A backup for the second reminder must be an active member (ADR-229).
  const backup = settings.data.escalateBackupUserId;
  if (backup) {
    const member = await withTenantTx(ctx.organizationId, (tx) =>
      tx.organizationMembership.findFirst({
        where: { organizationId: ctx.organizationId, userId: backup, status: "ACTIVE" },
        select: { id: true },
      }),
    );
    if (!member)
      throw businessRuleViolation("AGENT_BACKUP_NOT_MEMBER", "Choose an active member", {
        field: "escalateBackupUserId",
      });
  }
  if (!AUTONOMY_FOR[kind].includes(input.autonomy))
    throw businessRuleViolation("AGENT_AUTONOMY_NOT_OFFERED", "This agent only proposes", {
      field: "autonomy",
    });
  const extraRunHours = [...new Set(input.extraRunHours)]
    .filter((h) => h !== input.runHour)
    .sort((a, b) => a - b);
  if (extraRunHours.length && !mayRunSeveralTimes(kind))
    throw businessRuleViolation("AGENT_ONCE_A_DAY", "This agent runs once a day", {
      field: "extraRunHours",
    });
  if (extraRunHours.length > MAX_EXTRA_RUN_HOURS)
    throw businessRuleViolation("AGENT_TOO_MANY_RUNS", "At most three more hours a day", {
      field: "extraRunHours",
      max: MAX_EXTRA_RUN_HOURS,
    });
  if (input.enabled && !canRun(kind, ctx))
    throw businessRuleViolation(
      "AGENT_RUN_AS_NO_ACCESS",
      "Switch the agent on as someone who can do its work",
    );
  return withTenantTx(ctx.organizationId, async (tx) => {
    const before = await tx.agent.upsert({
      where: { organizationId_kind: { organizationId: ctx.organizationId, kind } },
      create: { organizationId: ctx.organizationId, kind },
      update: {},
    });
    const turningOn = input.enabled && !before.enabled;
    await tx.agent.update({
      where: { id: before.id },
      data: {
        enabled: input.enabled,
        autonomy: input.autonomy,
        runHour: input.runHour,
        runDays: input.runDays,
        extraRunHours,
        settings: settings.data as Json,
        // Whoever saves it switched on lends it their access from then on.
        ...(input.enabled ? { runAsUserId: ctx.userId } : {}),
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.updated",
      entityType: "agent",
      entityId: before.id,
      changes: {
        kind,
        enabled: input.enabled,
        autonomy: input.autonomy,
        runHour: input.runHour,
        runDays: input.runDays,
        extraRunHours,
        ...(turningOn ? { runAs: ctx.userId } : {}),
        // The change this save undid (ADR-266).
        ...(opts.undoOf ? { undoOf: opts.undoOf } : {}),
        // Field by field, for the changelog (ADR-264).
        changed: changedFields(
          {
            enabled: before.enabled,
            autonomy: before.autonomy,
            runHour: before.runHour,
            runDays: before.runDays,
            extraRunHours: before.extraRunHours,
            ...(readSettings(kind, before.settings) as Record<string, unknown>),
          },
          {
            enabled: input.enabled,
            autonomy: input.autonomy,
            runHour: input.runHour,
            runDays: input.runDays,
            extraRunHours,
            ...(settings.data as Record<string, unknown>),
          },
        ),
      },
    });
  });
}

// ─── Running ───

/** A proposal as far as deciding it goes (ADR-140, ADR-142). */
interface ProposalScope {
  kind: string;
  warehouseId: string | null;
  branchId: string | null;
  /** A follow-up carries its agent's kind (ADR-149). */
  detail?: unknown;
}

/**
 * Who may decide a proposal: the person who would do the work by hand —
 * ordering for the warehouse, approving invoice exceptions, recording food
 * safety at the branch, or managing recipes.
 */
export function mayDecide(
  grants: TenantContext["grants"],
  p: ProposalScope,
  warehouseBranch: ReadonlyMap<string, string | null>,
) {
  switch (p.kind) {
    case "PURCHASE_ORDER":
    case "REORDER":
    // Whoever may order for the warehouse asks for quotes too (ADR-295).
    case "RFQ":
      return (
        p.warehouseId !== null &&
        hasPermission(grants, "purchasing.manage", {
          branchId: warehouseBranch.get(p.warehouseId) ?? undefined,
          warehouseId: p.warehouseId,
        })
      );
    case "CREDIT_REQUEST":
      return hasPermission(grants, "invoices.manage");
    case "RAISE_NC":
      return (
        p.branchId !== null && hasPermission(grants, "foodsafety.record", { branchId: p.branchId })
      );
    case "PRICE_CHANGE":
    case "RECIPE_CHANGE":
      return hasPermission(grants, "recipes.manage");
    // Whoever makes labels (ADR-206).
    case "RELABEL":
      return hasPermission(grants, "nutrition.manage") && hasPermission(grants, "recipes.view");
    // Whoever keeps the catalog (ADR-246).
    case "DATA_FIX":
      return hasPermission(grants, "catalog.manage");
    // Whoever manages payments (ADR-205).
    case "PAYOUT_CLAIM":
      return hasPermission(grants, "payments.manage");
    // Whoever manages customers (ADR-182).
    case "WIN_BACK_CAMPAIGN":
      return hasPermission(grants, "customers.manage");
    // Whoever manages suppliers (ADR-181).
    case "SUPPLIER_SWITCH":
      return hasPermission(grants, "suppliers.manage");
    // Whoever manages the branch's POS (ADR-201).
    case "HOLD_TILL":
      return p.branchId !== null && hasPermission(grants, "pos.manage", { branchId: p.branchId });
    // Whoever manages the branch's rosters (ADR-178).
    case "ROSTER_REVIEW":
    // A draft roster too (ADR-296).
    case "ROSTER_DRAFT":
      return (
        p.branchId !== null && hasPermission(grants, "rosters.manage", { branchId: p.branchId })
      );
    // Whoever manages suppliers (ADR-291).
    case "LEAD_TIME":
      return hasPermission(grants, "suppliers.manage");
    // Whoever manages the menu, or the branch's POS (ADR-290).
    case "AVAILABILITY":
      return (
        p.branchId !== null &&
        (hasPermission(grants, "menu.manage") ||
          hasPermission(grants, "pos.manage", { branchId: p.branchId }))
      );
    // Whoever may produce in the kitchen (ADR-287).
    case "PRODUCE":
      return (
        p.warehouseId !== null &&
        hasPermission(grants, "production.manage", {
          branchId: warehouseBranch.get(p.warehouseId) ?? undefined,
          warehouseId: p.warehouseId,
        })
      );
    // Whoever may move stock out of the source warehouse (ADR-177).
    case "TRANSFER":
      return (
        p.warehouseId !== null &&
        hasPermission(grants, "inventory.transfer", {
          branchId: warehouseBranch.get(p.warehouseId) ?? undefined,
          warehouseId: p.warehouseId,
        })
      );
    case "FOLLOW_UP": {
      // Whoever could do the agent's own work, or manages settings.
      const kind = (p.detail as { agentKind?: AgentKindCode } | undefined)?.agentKind;
      return (
        hasPermission(grants, "org.settings.manage") ||
        (!!kind && kind in CAN_RUN && CAN_RUN[kind]({ grants } as TenantContext))
      );
    }
    default:
      return false;
  }
}

/**
 * Of these proposals, the ones still open that this person may decide, for
 * deciding from a notification (ADR-247). The decision itself goes through
 * decideProposal, with every check of the inbox.
 */
export async function decidableProposals(ctx: TenantContext, ids: readonly string[]) {
  const out = new Map<string, { id: string; kind: string; title: string; detail: unknown }>();
  if (ids.length === 0 || !featureOn(ctx, FEATURE)) return out;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const rows = await tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: [...ids] }, status: "OPEN" },
      select: {
        id: true,
        kind: true,
        title: true,
        detail: true,
        warehouseId: true,
        branchId: true,
      },
    });
    const whBranch = await warehouseBranchesInTx(
      tx,
      ctx.organizationId,
      rows.flatMap((r) => (r.warehouseId ? [r.warehouseId] : [])),
    );
    for (const r of rows)
      if (mayDecide(ctx.grants, r, whBranch))
        out.set(r.id, { id: r.id, kind: r.kind, title: r.title, detail: r.detail });
    return out;
  });
}

export async function warehouseBranchesInTx(tx: Tx, organizationId: string, ids: string[]) {
  const whs = ids.length
    ? await tx.warehouse.findMany({
        where: { organizationId, id: { in: ids } },
        select: { id: true, branchId: true },
      })
    : [];
  return new Map(whs.map((w) => [w.id, w.branchId]));
}

async function notifyRunInTx(
  tx: Tx,
  organizationId: string,
  kind: AgentKindCode,
  runId: string,
  result: { findings: Finding[]; proposals: NewProposal[]; businessDate?: string },
  runAsUserId: string,
) {
  const members = await membersWithGrantsInTx(tx, organizationId);
  if (kind !== "DAILY_CLOSE") {
    if (result.proposals.length === 0) return;
    const scopes = result.proposals.map((p) => ({
      kind: p.kind,
      warehouseId: p.warehouseId ?? null,
      branchId: p.branchId ?? null,
    }));
    const whBranch = await warehouseBranchesInTx(
      tx,
      organizationId,
      scopes.flatMap((p) => (p.warehouseId ? [p.warehouseId] : [])),
    );
    const users = members
      .filter((m) => scopes.some((p) => mayDecide(m.grants, p, whBranch)))
      .map((m) => m.userId);
    await notifyInTx(tx, organizationId, users, {
      kind: "AGENT_PROPOSALS",
      params: { count: result.proposals.length },
      link: "/agents/inbox",
      dedupeKey: `agent-run:${runId}`,
    });
    return;
  }
  const branches = [...new Set(result.findings.flatMap((f) => (f.branchId ? [f.branchId] : [])))];
  if (result.findings.filter((f) => f.severity !== "INFO").length === 0) return;
  const users = members
    .filter((m) => branches.some((b) => hasPermission(m.grants, "pos.manage", { branchId: b })))
    .map((m) => m.userId);
  await notifyInTx(tx, organizationId, [...users, runAsUserId], {
    kind: "AGENT_DAILY_CLOSE",
    params: { count: result.findings.length, date: result.businessDate ?? "" },
    link: `/agents/runs/${runId}`,
    dedupeKey: `agent-run:${runId}`,
  });
}

/** Equal as JSON whatever the key order (the database stores JSONB keys in its own order). */
function sameJson(a: unknown, b: unknown) {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/**
 * Run an agent once. It acts as `runAsUserId` with that person's current
 * access (gone access: the run fails and says so), and records the run.
 */
export async function runAgent(
  organizationId: string,
  agentId: string,
  trigger: "SCHEDULE" | "MANUAL" | "RETRY",
  runAsUserId: string,
  opts: { startedByUserId?: string; date?: string; scope?: RunScope } = {},
) {
  const started = Date.now();
  const branchScope = opts.scope && "branchId" in opts.scope ? opts.scope.branchId : null;
  const { agent, run, slug } = await withTenantTx(organizationId, async (tx) => {
    const agent = await tx.agent.findFirstOrThrow({ where: { organizationId, id: agentId } });
    const run = await tx.agentRun.create({
      data: {
        organizationId,
        agentId,
        trigger,
        startedByUserId: opts.startedByUserId ?? null,
        branchId: branchScope,
      },
      select: { id: true },
    });
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { slug: true },
    });
    return { agent, run, slug: org.slug };
  });
  const kind = agent.kind as AgentKindCode;
  let calls = 0;
  // A run stops at its next step once past its time budget (ADR-256), so one slow run
  // never holds the job runner; a run that has already written something is let finish.
  let wrote = false;
  const count = (afterWrite = false) => {
    calls += 1;
    if (afterWrite) wrote = true;
    else if (!wrote && Date.now() - started > runTimeBudgetMs)
      throw businessRuleViolation(
        "AGENT_RUN_TOO_LONG",
        `The run took longer than ${Math.round(runTimeBudgetMs / 60_000)} minutes and was stopped`,
      );
  };
  const finish = (data: Prisma.AgentRunUpdateInput) =>
    withTenantTx(organizationId, async (tx) => {
      await tx.agentRun.update({
        where: { id: run.id },
        data: {
          ...data,
          finishedAt: new Date(),
          durationMs: Date.now() - started,
          toolCalls: calls,
        },
      });
      await tx.agent.update({ where: { id: agent.id }, data: { lastRunAt: new Date() } });
    });
  try {
    // The person's access now, with the run's id on everything it changes.
    const ctx = await withSystemTx((tx) =>
      resolveTenantContext(tx, runAsUserId, slug, `agent-run:${run.id}`),
    );
    if (!ctx)
      throw businessRuleViolation("AGENT_RUN_AS_NO_ACCESS", "The agent's person has no access");
    if (!featureOn(ctx, FEATURE))
      throw businessRuleViolation(
        "FEATURE_DISABLED",
        "Agents are switched off for the organization",
      );
    if (!canRun(kind, ctx))
      throw businessRuleViolation(
        "AGENT_RUN_AS_NO_ACCESS",
        "The agent's person cannot do its work",
      );
    // A scheduled run for one branch at its own hour, or the rest of them (ADR-208).
    const settings =
      opts.scope && isBranchAgent(kind)
        ? scopedSettings(readSettings(kind, agent.settings), opts.scope)
        : agent.settings;
    const result = await runKind(kind, ctx, settings, agent.autonomy, count, opts.date);
    const businessDate = result.businessDate;
    const created: NewProposal[] = [];
    const saved: Array<{
      id: string;
      kind: string;
      detail: Prisma.JsonValue;
      warehouseId: string | null;
    }> = [];
    await withTenantTx(organizationId, async (tx) => {
      // Suggestions replace the last run's open ones for the same warehouse (drafts count as on order).
      const suggestWarehouses = result.proposals.flatMap((p) =>
        p.kind === "REORDER" && p.warehouseId ? [p.warehouseId] : [],
      );
      if (suggestWarehouses.length)
        await tx.agentProposal.updateMany({
          where: {
            organizationId,
            agentId: agent.id,
            status: "OPEN",
            kind: "REORDER",
            warehouseId: { in: suggestWarehouses },
          },
          data: { status: "SUPERSEDED" },
        });
      // One open proposal per record (ADR-142): an unchanged one stays, a changed one
      // replaces it, and nothing is proposed again for 30 days after an approval.
      const since = new Date(Date.now() - 30 * 86_400_000);
      const now = new Date();
      let paused = 0;
      for (const p of result.proposals) {
        if (p.kind === "REORDER" || p.kind === "PURCHASE_ORDER" || !p.entityId) {
          created.push(p);
          continue;
        }
        // Rejected as not needed or already done twice in 30 days: not again for now (ADR-155).
        const rejections = await tx.agentProposal.findMany({
          where: {
            organizationId,
            agentId: agent.id,
            kind: p.kind,
            entityId: p.entityId,
            branchId: p.branchId ?? null,
            status: "REJECTED",
            rejectionReason: { in: [...PAUSING_REASONS] },
            decidedAt: { gte: new Date(now.getTime() - PAUSE_LOOKBACK_MS) },
          },
          select: { rejectionReason: true, decidedAt: true, pauseLiftedAt: true },
        });
        if (
          pausedUntil(
            rejections.map((r) => ({ ...r, reason: r.rejectionReason })),
            now,
          )
        ) {
          paused += 1;
          continue;
        }
        const earlier = await tx.agentProposal.findMany({
          where: {
            organizationId,
            agentId: agent.id,
            kind: p.kind,
            entityId: p.entityId,
            branchId: p.branchId ?? null,
            OR: [{ status: "OPEN" }, { status: "APPROVED", decidedAt: { gte: since } }],
          },
          select: { id: true, status: true, detail: true },
        });
        // A kitchen plans every day: an approved plan does not hold back tomorrow's (ADR-287).
        // Nor does a dish sold out yesterday stay off today's proposals (ADR-290).
        if (
          p.kind !== "PRODUCE" &&
          p.kind !== "AVAILABILITY" &&
          // A roster is drafted every week (ADR-296).
          p.kind !== "ROSTER_DRAFT" &&
          earlier.some((e) => e.status === "APPROVED")
        )
          continue;
        const open = earlier.filter((e) => e.status === "OPEN");
        if (open.some((e) => sameJson(e.detail, p.detail))) continue;
        if (open.length)
          await tx.agentProposal.updateMany({
            where: { id: { in: open.map((e) => e.id) }, status: "OPEN" },
            data: { status: "SUPERSEDED" },
          });
        created.push(p);
      }
      if (paused)
        result.findings.push({
          severity: "INFO",
          code: "PAUSED_BY_REJECTIONS",
          params: { count: paused },
          link: "/agents/inbox?status=REJECTED",
        });
      for (const p of created)
        saved.push(
          await tx.agentProposal.create({
            data: {
              organizationId,
              agentId: agent.id,
              runId: run.id,
              kind: p.kind,
              title: p.title.slice(0, 200),
              detail: p.detail as Json,
              warehouseId: p.warehouseId ?? null,
              branchId: p.branchId ?? null,
              entityType: p.entityType ?? null,
              entityId: p.entityId ?? null,
            },
            select: { id: true, kind: true, detail: true, warehouseId: true },
          }),
        );
      await tx.agentRun.update({
        where: { id: run.id },
        data: {
          status: "SUCCEEDED",
          finishedAt: new Date(),
          durationMs: Date.now() - started,
          toolCalls: calls,
          summary: result.summary as Json,
          findings: result.findings as unknown as Json,
          businessDate: businessDate ? new Date(businessDate) : null,
        },
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "agent.ran",
        entityType: "agent",
        entityId: agent.id,
        changes: {
          kind,
          trigger,
          run: run.id,
          findings: result.findings.length,
          proposals: created.length,
        },
      });
      await notifyRunInTx(
        tx,
        organizationId,
        kind,
        run.id,
        { ...result, proposals: created, businessDate },
        runAsUserId,
      );
    });
    await withTenantTx(organizationId, (tx) =>
      tx.agent.update({ where: { id: agent.id }, data: { lastRunAt: new Date() } }),
    );
    await recordUsage(organizationId, "agent.runs", 1, kind, ctx.timeZone);
    // Within its limits the agent carries out its own proposals (ADR-145).
    if (agent.autonomy === "ACT" && saved.length) await scheduleActions(ctx, agent, kind, saved);
    // Written by Claude when the assistant is on (ADR-141); never fails the run.
    await explainRun(organizationId, run.id).catch(() => undefined);
    // Claude looks into the run's critical findings when the agent is set to (ADR-149).
    if (readSettings(kind, agent.settings).investigateCritical)
      await investigateCriticalFindings(ctx, run.id, result.findings).catch(() => undefined);
    return { runId: run.id, status: "SUCCEEDED" as const };
  } catch (error) {
    await finish({ status: "FAILED", error: errorText(error) });
    return {
      runId: run.id,
      status: "FAILED" as const,
      error: errorText(error),
      // Whether trying again later may help (ADR-213).
      retryable: isRetryable(error),
    };
  }
}

/** How long an agent run may take before it is stopped at its next step (ADR-256). */
export const RUN_TIME_BUDGET_MS = 5 * 60_000;
let runTimeBudgetMs = RUN_TIME_BUDGET_MS;
/** For tests: a shorter budget (null: back to the default). */
export function setRunTimeBudgetForTests(ms: number | null) {
  runTimeBudgetMs = ms ?? RUN_TIME_BUDGET_MS;
}

type KindResult = {
  summary: Record<string, unknown>;
  findings: Finding[];
  proposals: NewProposal[];
  businessDate?: string;
};

/** One agent's own work, as a person, with its settings (shared by runs and previews, ADR-185). */
async function runKind(
  kind: AgentKindCode,
  ctx: TenantContext,
  settings: unknown,
  autonomy: string,
  count: (afterWrite?: boolean) => void,
  date?: string,
): Promise<KindResult> {
  switch (kind) {
    case "REPLENISHMENT":
      return runReplenishment(
        ctx,
        readSettings("REPLENISHMENT", settings),
        // Acting within limits starts from drafts, like DRAFT (ADR-145).
        autonomy === "SUGGEST" ? "SUGGEST" : "DRAFT",
        count,
      );
    // Branch by branch, with each branch's own settings (ADR-190).
    case "DAILY_CLOSE": {
      const plans = branchPlans(readSettings("DAILY_CLOSE", settings));
      const results: KindResult[] = [];
      for (const plan of plans) results.push(await runDailyClose(ctx, plan, date ?? null, count));
      return mergeResults(results);
    }
    case "INVOICE_MATCHING":
      return runInvoiceMatching(ctx, readSettings("INVOICE_MATCHING", settings), count);
    case "FOOD_SAFETY": {
      const results: KindResult[] = [];
      for (const plan of branchPlans(readSettings("FOOD_SAFETY", settings)))
        results.push(await runFoodSafety(ctx, plan, count));
      return mergeResults(results);
    }
    case "WASTE_EXPIRY":
      return runWasteExpiry(ctx, readSettings("WASTE_EXPIRY", settings), count);
    case "LABOUR_SALES": {
      const results: KindResult[] = [];
      for (const plan of branchPlans(readSettings("LABOUR_SALES", settings)))
        results.push(await runLabourSales(ctx, plan, count));
      return mergeResults(results);
    }
    case "WIN_BACK":
      return runWinBack(ctx, readSettings("WIN_BACK", settings), count);
    case "DELIVERY_PAYOUTS":
      return runDeliveryPayouts(ctx, readSettings("DELIVERY_PAYOUTS", settings), count);
    case "ALLERGEN_LABELS":
      return runAllergenLabels(ctx, readSettings("ALLERGEN_LABELS", settings), count);
    case "SUPPLIER_PRICES":
      return runSupplierPrices(ctx, readSettings("SUPPLIER_PRICES", settings), count);
    case "MENU_MARGIN":
      return runMenuMargin(ctx, readSettings("MENU_MARGIN", settings), count);
    case "MASTER_DATA":
      return runMasterData(ctx, readSettings("MASTER_DATA", settings), count);
    case "PEOPLE_COMPLIANCE":
      return runPeopleCompliance(ctx, readSettings("PEOPLE_COMPLIANCE", settings), count);
    case "UTILITIES":
      return runUtilities(ctx, readSettings("UTILITIES", settings), count);
    case "USAGE_VARIANCE":
      return runUsageVariance(ctx, readSettings("USAGE_VARIANCE", settings), count);
    case "GO_LIVE":
      return runGoLive(ctx, readSettings("GO_LIVE", settings), count);
    case "SUPPLIER_DELIVERY":
      return runSupplierDelivery(ctx, readSettings("SUPPLIER_DELIVERY", settings), count);
    case "PREP_PLANNING":
      return runPrepPlanning(ctx, readSettings("PREP_PLANNING", settings), count);
    case "SOLD_OUT":
      return runSoldOut(ctx, readSettings("SOLD_OUT", settings), count);
  }
}

/**
 * Preview an agent (ADR-185): its work with the settings as typed, as the
 * person asking, without saving anything — no run, no proposals, no drafts
 * (always as SUGGEST), no Claude, no usage. Before the inbox's pauses and
 * the one-open-per-record rule, which only a real run applies.
 */
export async function previewAgent(
  ctx: TenantContext,
  kind: AgentKindCode,
  /** Settings as typed; left out, the agent's saved settings. */
  rawSettings?: unknown,
) {
  assertPermission(ctx.grants, "org.settings.manage");
  if (!featureOn(ctx, FEATURE)) throw forbidden("Agents are switched off");
  if (!AGENT_KINDS.includes(kind)) throw notFound("Agent");
  assertInPlan(ctx, kind);
  if (!canRun(kind, ctx))
    throw businessRuleViolation(
      "AGENT_RUN_AS_NO_ACCESS",
      "You cannot do this agent's work yourself",
    );
  const stored =
    rawSettings === undefined
      ? ((
          await withTenantTx(ctx.organizationId, (tx) =>
            tx.agent.findFirst({
              where: { organizationId: ctx.organizationId, kind },
              select: { settings: true },
            }),
          )
        )?.settings ?? {})
      : rawSettings;
  const parsed = settingsSchema(kind).safeParse(stored ?? {});
  if (!parsed.success) throw validationFailed(parsed.error);
  let calls = 0;
  const r = await runKind(kind, ctx, parsed.data, "SUGGEST", () => {
    calls += 1;
  });
  return {
    summary: r.summary,
    findings: r.findings,
    proposals: r.proposals.map((p) => ({ kind: p.kind, title: p.title, detail: p.detail })),
    reads: calls,
  };
}

/**
 * A scheduled run (ADR-140). The daily close catches up (ADR-159): it checks
 * every day since the last day it checked successfully, up to 7, one run per
 * day, oldest first; the other agents run once.
 */
export async function runScheduledAgent(
  organizationId: string,
  agentId: string,
  runAsUserId: string,
  /** One branch at its own hour, or the rest of the branches (ADR-208). */
  scope?: RunScope,
  /** RETRY: a failed scheduled run tried once more (ADR-213). */
  trigger: "SCHEDULE" | "RETRY" = "SCHEDULE",
) {
  const agent = await withTenantTx(organizationId, (tx) =>
    tx.agent.findFirstOrThrow({
      where: { organizationId, id: agentId },
      select: { kind: true, organization: { select: { timeZone: true } } },
    }),
  );
  if (agent.kind !== "DAILY_CLOSE")
    return [await runAgent(organizationId, agentId, trigger, runAsUserId, { scope })];
  // A branch's own run checks the day that ended in its time zone, and catches up
  // only on its own runs; the organization run only on organization runs.
  const branchId = scope && "branchId" in scope ? scope.branchId : null;
  const branchZone = branchId
    ? await withTenantTx(organizationId, (tx) =>
        tx.branch.findFirst({
          where: { organizationId, id: branchId },
          select: { timeZone: true },
        }),
      )
    : null;
  const yesterday = addDays(businessDate(branchZone?.timeZone ?? agent.organization.timeZone), -1);
  const recent = await withTenantTx(organizationId, (tx) =>
    tx.agentRun.findMany({
      where: {
        organizationId,
        agentId,
        status: "SUCCEEDED",
        branchId,
        businessDate: { not: null, gte: new Date(addDays(yesterday, -(CATCH_UP_DAYS + 30))) },
      },
      select: { businessDate: true },
      orderBy: { businessDate: "desc" },
    }),
  );
  const checked = new Set(recent.map((r) => r.businessDate!.toISOString().slice(0, 10)));
  const last = recent[0]?.businessDate?.toISOString().slice(0, 10) ?? null;
  const results = [];
  for (const date of daysToCheck(yesterday, last, checked))
    results.push(await runAgent(organizationId, agentId, trigger, runAsUserId, { date, scope }));
  return results;
}

/**
 * The retry of a failed scheduled run, an hour later (ADR-213): skipped when
 * the agent is off by then, or when it has run successfully since for the
 * same scope (a Run now counts for every branch). Runs as the agent's person
 * at that time.
 */
export async function retryScheduledAgent(
  organizationId: string,
  agentId: string,
  failedAt: Date,
  scope?: RunScope,
) {
  const branchId = scope && "branchId" in scope ? scope.branchId : null;
  const { agent, since } = await withTenantTx(organizationId, async (tx) => ({
    agent: await tx.agent.findFirst({
      where: { organizationId, id: agentId },
      select: { enabled: true, runAsUserId: true },
    }),
    since: await tx.agentRun.findFirst({
      where: {
        organizationId,
        agentId,
        status: "SUCCEEDED",
        startedAt: { gt: failedAt },
        OR: [{ branchId }, { branchId: null, trigger: "MANUAL" }],
      },
      select: { id: true },
    }),
  }));
  if (!agent?.enabled || !agent.runAsUserId || since) return [];
  return runScheduledAgent(organizationId, agentId, agent.runAsUserId, scope, "RETRY");
}

/** Run now from Settings: as the agent's person when on, else as the one asking. */
export async function runAgentNow(ctx: TenantContext, kind: AgentKindCode) {
  assertPermission(ctx.grants, "org.settings.manage");
  if (!featureOn(ctx, FEATURE)) throw forbidden("Agents are switched off");
  assertInPlan(ctx, kind);
  const agent = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agent.upsert({
      where: { organizationId_kind: { organizationId: ctx.organizationId, kind } },
      create: { organizationId: ctx.organizationId, kind },
      update: {},
    }),
  );
  return runAgent(
    ctx.organizationId,
    agent.id,
    "MANUAL",
    agent.enabled && agent.runAsUserId ? agent.runAsUserId : ctx.userId,
    { startedByUserId: ctx.userId },
  );
}

/** For the job runner: each organization's switched-on agents due now, with the hour they are due for (ADR-191). */
export async function dueAgents(
  now: Date,
  localDateHour: (at: Date, tz: string) => { date: string; hour: number },
) {
  return withSystemTx(async (tx) => {
    const agents = await tx.agent.findMany({
      where: { enabled: true, runAsUserId: { not: null }, organization: { status: "ACTIVE" } },
      select: {
        id: true,
        organizationId: true,
        runHour: true,
        runDays: true,
        extraRunHours: true,
        kind: true,
        settings: true,
        runAsUserId: true,
        organization: {
          select: {
            timeZone: true,
            disabledFeatures: true,
            billingPlan: { select: { excludedModules: true, excludedAgents: true } },
          },
        },
      },
    });
    const due: Array<{
      agentId: string;
      organizationId: string;
      runAsUserId: string;
      date: string;
      slot: number;
      dedupeKey: string;
      scope?: RunScope;
    }> = [];
    for (const a of agents) {
      if (!featureOn(a.organization, FEATURE)) continue;
      // Not in the organization's plan (ADR-327): it does not run.
      if (a.organization.billingPlan?.excludedAgents.includes(a.kind)) continue;
      const kind = a.kind as AgentKindCode;
      // Branches with their own hour (ADR-208) run apart from the organization run.
      const own = isBranchAgent(kind) ? branchRunHours(readSettings(kind, a.settings)) : [];
      const local = localDateHour(now, a.organization.timeZone);
      // Its main hour and, for some agents, more hours (ADR-191): the latest that has come.
      const slots = runSlots(a.runHour, mayRunSeveralTimes(kind) ? a.extraRunHours : []);
      const slot = dueSlot(slots, local.hour);
      // Only on its weekdays (ADR-157).
      if (slot !== null && a.runDays.includes(isoWeekday(local.date)))
        due.push({
          agentId: a.id,
          organizationId: a.organizationId,
          runAsUserId: a.runAsUserId!,
          date: local.date,
          slot,
          dedupeKey: runKey(a.id, local.date, slots, slot),
          ...(own.length ? { scope: { rest: true } as const } : {}),
        });
      if (own.length === 0) continue;
      const zones = new Map(
        (
          await tx.branch.findMany({
            where: { organizationId: a.organizationId, id: { in: own.map((b) => b.branchId) } },
            select: { id: true, timeZone: true, archivedAt: true },
          })
        )
          .filter((b) => b.archivedAt === null)
          .map((b) => [b.id, b.timeZone ?? a.organization.timeZone]),
      );
      for (const b of own) {
        const zone = zones.get(b.branchId);
        if (!zone) continue;
        const here = localDateHour(now, zone);
        if (here.hour < b.runHour || !a.runDays.includes(isoWeekday(here.date))) continue;
        due.push({
          agentId: a.id,
          organizationId: a.organizationId,
          runAsUserId: a.runAsUserId!,
          date: here.date,
          slot: b.runHour,
          dedupeKey: `agents.run:${a.id}:${here.date}:branch:${b.branchId}`,
          scope: { branchId: b.branchId },
        });
      }
    }
    return due;
  });
}

// ─── Reading ───

export async function listRuns(
  ctx: TenantContext,
  /** branch: one branch's own runs, or "ORG" for organization-wide runs (ADR-210). */
  opts: { limit?: number; branch?: string; maxLimit?: number } = {},
) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const branch =
    opts.branch === "ORG"
      ? { branchId: null }
      : opts.branch && /^[0-9a-f-]{36}$/i.test(opts.branch)
        ? { branchId: opts.branch }
        : {};
  return withTenantTx(ctx.organizationId, async (tx) => {
    const reach = await reachBranchIdsInTx(tx, ctx);
    const runs = await tx.agentRun.findMany({
      where: {
        organizationId: ctx.organizationId,
        agent: { kind: { in: [...kinds] } },
        ...branch,
        // Only the branches this person works in (ADR-212).
        AND: [runReachWhere(reach)],
      },
      orderBy: { startedAt: "desc" },
      take: Math.min(opts.limit ?? 50, opts.maxLimit ?? 200),
      include: {
        agent: { select: { kind: true, autonomy: true } },
        // The branch a run was for, when it ran at the branch's own hour (ADR-208).
        branch: { select: { code: true, name: true } },
        proposals: { select: { branchId: true, warehouseId: true } },
      },
    });
    const warehouseBranch = await warehouseBranchesInTx(tx, ctx.organizationId, [
      ...new Set(
        runs.flatMap((r) => r.proposals.flatMap((p) => (p.warehouseId ? [p.warehouseId] : []))),
      ),
    ]);
    // Findings by severity and proposals, counted for the person's branches (ADR-214, ADR-238).
    return runs.map(({ proposals, ...r }) => {
      const mine = runForReach(
        {
          findings: Array.isArray(r.findings)
            ? (r.findings as Array<{ severity?: string; branchId?: string }>)
            : [],
          summary:
            r.summary && typeof r.summary === "object" && !Array.isArray(r.summary)
              ? (r.summary as Record<string, unknown>)
              : {},
          proposals: proposals.map((p) => ({
            branchId:
              p.branchId ?? (p.warehouseId ? (warehouseBranch.get(p.warehouseId) ?? null) : null),
          })),
        },
        reach,
      );
      const by = (sev: string) => mine.findings.filter((f) => f.severity === sev).length;
      return {
        ...r,
        // The summary's figures for the person's branches only (ADR-214).
        summary: mine.summary as Prisma.JsonValue,
        counts: {
          findings: mine.findings.length,
          critical: by("CRITICAL"),
          warning: by("WARNING"),
          info: by("INFO"),
          proposals: mine.proposals.length,
          partial: mine.partial,
        },
      };
    });
  });
}

export async function getRun(ctx: TenantContext, runId: string) {
  const { run, reach, forBranches, warehouseBranch } = await withTenantTx(
    ctx.organizationId,
    async (tx) => {
      const reach = await reachBranchIdsInTx(tx, ctx);
      const run = await tx.agentRun.findFirst({
        // Another branch's own run is out of reach (ADR-212).
        where: { organizationId: ctx.organizationId, id: runId, ...runReachWhere(reach) },
        include: {
          agent: { select: { kind: true, autonomy: true } },
          proposals: { orderBy: { createdAt: "asc" } },
        },
      });
      const whIds = [...new Set((run?.proposals ?? []).flatMap((p) => p.warehouseId ?? []))];
      const warehouses =
        reach && whIds.length
          ? await tx.warehouse.findMany({
              where: { organizationId: ctx.organizationId, id: { in: whIds } },
              select: { id: true, branchId: true },
            })
          : [];
      // Claude's explanation for these branches, if one was asked for (ADR-216).
      const forBranches =
        run && reach
          ? await tx.agentRunBranchExplanation.findFirst({
              where: {
                organizationId: ctx.organizationId,
                runId: run.id,
                branchKey: branchKeyOf(reach),
              },
              orderBy: { createdAt: "desc" },
            })
          : null;
      return {
        run,
        reach,
        forBranches,
        warehouseBranch: new Map(warehouses.map((w) => [w.id, w.branchId])),
      };
    },
  );
  if (!run || !canSeeKind(ctx, run.agent.kind as AgentKindCode)) throw notFound("Agent run");
  // Within an organization run, only this person's branches (ADR-214).
  const view = runForReach(
    {
      findings: run.findings as unknown as Finding[],
      summary: run.summary as Record<string, unknown>,
      proposals: run.proposals.map((p) => ({
        ...p,
        branchId:
          p.branchId ?? (p.warehouseId ? (warehouseBranch.get(p.warehouseId) ?? null) : null),
      })),
    },
    reach,
  );
  const proposalIds = new Set(view.proposals.map((p) => p.id));
  return {
    ...run,
    findings: view.findings,
    summary: view.summary as Prisma.JsonValue,
    proposals: run.proposals.filter((p) => proposalIds.has(p.id)),
    /** Something of other branches is left out (ADR-214); the explanation covers them, so it is too. */
    partial: view.partial,
    /** The branches the explanation is for, when partial (ADR-216). */
    reachBranchIds: view.partial ? reach : null,
    // When partial, the explanation written for these branches, if any (ADR-216).
    ...(view.partial
      ? {
          explanation: readExplanation(forBranches?.explanation ?? null),
          explanationModel: forBranches?.model ?? null,
          explanationError: forBranches?.error ?? null,
          explainedAt: forBranches?.explanation ? forBranches.createdAt : null,
        }
      : { explanation: readExplanation(run.explanation) }),
  };
}

/**
 * What changed since the previous successful run of the same agent, for the
 * same branch or the whole organization (ADR-260): findings new in this run,
 * still there, and gone since. Both runs as this person sees them (ADR-214).
 */
export async function compareWithPreviousRun(ctx: TenantContext, runId: string) {
  const run = await getRun(ctx, runId);
  const prev = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentRun.findFirst({
      where: {
        organizationId: ctx.organizationId,
        agentId: run.agentId,
        branchId: run.branchId,
        status: "SUCCEEDED",
        startedAt: { lt: run.startedAt },
      },
      orderBy: { startedAt: "desc" },
      select: { id: true },
    }),
  );
  if (!prev || run.status !== "SUCCEEDED")
    return { previous: null, added: [], still: [], resolved: [] };
  const before = await getRun(ctx, prev.id);
  const r = compareFindings(run.findings, before.findings);
  return {
    previous: { id: before.id, startedAt: before.startedAt, businessDate: before.businessDate },
    added: r.added,
    still: r.still,
    resolved: r.resolved,
  };
}

/** At most this many critical findings are investigated after a run (ADR-149). */
export const AUTO_INVESTIGATE_MAX = 3;

/**
 * After a run: Claude investigates up to three critical findings, as the
 * agent's person, while the assistant is on and the AI limit allows. It stops
 * at the first refusal of that kind and never fails the run.
 */
async function investigateCriticalFindings(
  ctx: TenantContext,
  runId: string,
  findings: readonly Finding[],
) {
  if (!canUseAssistant(ctx)) return;
  const critical = findings
    .map((f, i) => ({ f, i }))
    .filter((x) => x.f.severity === "CRITICAL")
    .slice(0, AUTO_INVESTIGATE_MAX);
  for (const { i } of critical) {
    try {
      await investigateFinding(ctx, runId, i, { automatic: true });
    } catch {
      return; // not connected, or the monthly AI limit is reached
    }
  }
}

/**
 * Turn an investigation's next step into a follow-up in the inbox (ADR-149).
 * Accepting it records who took it on; the app itself changes nothing.
 */
export async function followUpFromInvestigation(ctx: TenantContext, investigationId: string) {
  if (!canUseAssistant(ctx)) throw forbidden();
  const inv = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentInvestigation.findFirst({
      where: { organizationId: ctx.organizationId, id: investigationId },
    }),
  );
  if (!inv) throw notFound("Investigation");
  const run = await getRun(ctx, inv.runId);
  if (!run.findings.some((f) => f.index === inv.findingIndex)) throw notFound("Investigation");
  const result = inv.result as InvestigationResult | null;
  if (inv.status !== "OK" || !result)
    throw businessRuleViolation("INVESTIGATION_FAILED", "This investigation has no next step");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const existing = await tx.agentProposal.findFirst({
      where: {
        organizationId: ctx.organizationId,
        kind: "FOLLOW_UP",
        entityType: "agent_investigation",
        entityId: inv.id,
      },
      select: { id: true },
    });
    if (existing) return existing;
    const agent = await tx.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: run.agent.kind },
      select: { id: true },
    });
    const finding = run.findings[inv.findingIndex];
    const p = await tx.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "FOLLOW_UP",
        title: result.nextStep.title.en.slice(0, 200),
        detail: {
          agentKind: run.agent.kind,
          findingCode: inv.findingCode,
          nextStep: result.nextStep,
        } as Json,
        branchId: finding?.branchId ?? null,
        entityType: "agent_investigation",
        entityId: inv.id,
      },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.follow_up_created",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { investigation: inv.id, kind: result.nextStep.kind },
    });
    return p;
  });
}

/** At most this many open follow-ups from outside agents per run (ADR-184). */
export const OUTSIDE_FOLLOW_UPS_PER_RUN = 5;

const outsideFollowUpSchema = z.object({
  kind: z.enum(["MESSAGE", "CHECK", "CHANGE"], { error: "invalidOption" }),
  title: z.string().trim().min(1, { error: "required" }).max(200),
  body: z.string().trim().min(1, { error: "required" }).max(2000),
  titleAr: z.string().trim().max(200).optional(),
  bodyAr: z.string().trim().max(2000).optional(),
  source: z.string().trim().max(80).optional(),
});

/**
 * A next step an outside agent suggests on a run (ADR-184), as a follow-up in
 * the inbox for a person to take on, like an investigation's (ADR-149). Only
 * on a run the person may see, by someone who could take it on; at most five
 * open ones from outside per run. The app changes nothing else.
 */
export async function followUpFromOutside(ctx: TenantContext, runId: string, raw: unknown) {
  const parsed = outsideFollowUpSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  const run = await getRun(ctx, runId);
  const kind = run.agent.kind as AgentKindCode;
  if (!hasPermission(ctx.grants, "org.settings.manage") && !canRun(kind, ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const open = await tx.agentProposal.count({
      where: {
        organizationId: ctx.organizationId,
        runId: run.id,
        kind: "FOLLOW_UP",
        status: "OPEN",
        entityType: "outside_agent",
      },
    });
    if (open >= OUTSIDE_FOLLOW_UPS_PER_RUN)
      throw businessRuleViolation(
        "TOO_MANY_FOLLOW_UPS",
        `At most ${OUTSIDE_FOLLOW_UPS_PER_RUN} open follow-ups from outside agents per run`,
      );
    const agent = await tx.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind },
      select: { id: true },
    });
    const p = await tx.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "FOLLOW_UP",
        title: v.title.slice(0, 200),
        detail: {
          agentKind: kind,
          outside: true,
          source: v.source ?? null,
          nextStep: {
            kind: v.kind,
            title: { en: v.title, ar: v.titleAr || v.title },
            body: { en: v.body, ar: v.bodyAr || v.body },
          },
        } as Json,
        entityType: "outside_agent",
      },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.follow_up_created",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { run: run.id, kind: v.kind, outside: true },
    });
    return p;
  });
}

/**
 * The proposal kinds and how to suggest a follow-up, for outside agents
 * (ADR-259). With a run, also how many outside follow-ups it still takes and
 * whether this person may add one; the run must be one they may see.
 */
export async function proposalTemplates(ctx: TenantContext, runId?: string) {
  const kinds = Object.entries(PROPOSAL_CATALOG).map(([kind, info]) => ({ kind, ...info }));
  const followUp = {
    tool: "propose_follow_up",
    steps: FOLLOW_UP_STEPS,
    fields: FOLLOW_UP_FIELDS,
    examples: FOLLOW_UP_EXAMPLES,
    perRun: OUTSIDE_FOLLOW_UPS_PER_RUN,
  };
  if (!runId) return { kinds, followUp, run: null };
  const run = await getRun(ctx, runId);
  const kind = run.agent.kind as AgentKindCode;
  const open = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.count({
      where: {
        organizationId: ctx.organizationId,
        runId: run.id,
        kind: "FOLLOW_UP",
        status: "OPEN",
        entityType: "outside_agent",
      },
    }),
  );
  const mayPropose = hasPermission(ctx.grants, "org.settings.manage") || canRun(kind, ctx);
  return {
    kinds,
    followUp,
    run: {
      runId: run.id,
      agentKind: kind,
      status: run.status,
      openFromOutside: open,
      remaining: Math.max(0, OUTSIDE_FOLLOW_UPS_PER_RUN - open),
      mayPropose,
    },
  };
}

/** Claude investigates one finding of a run the person may see (ADR-148). */
export async function investigateAgentFinding(
  ctx: TenantContext,
  runId: string,
  findingIndex: number,
) {
  const run = await getRun(ctx, runId);
  if (run.status !== "SUCCEEDED")
    throw businessRuleViolation("AGENT_RUN_NOT_SUCCEEDED", "Only a successful run is investigated");
  if (!canUseAssistant(ctx)) throw forbidden();
  // Only a finding this person sees (ADR-214).
  if (!run.findings.some((f) => f.index === findingIndex)) throw notFound("Finding");
  return investigateFinding(ctx, run.id, findingIndex);
}

/** The latest investigation of each finding, for a run the person may see. */
export async function runInvestigations(ctx: TenantContext, runId: string) {
  const run = await getRun(ctx, runId);
  // Only those of findings this person sees (ADR-214).
  const shown = new Set(run.findings.map((f) => f.index));
  const all = await investigationsOf(ctx, runId);
  return new Map([...all].filter(([index]) => shown.has(index)));
}

/** Explain a run (again) from its page (ADR-141). */
export async function explainAgentRun(ctx: TenantContext, runId: string) {
  const run = await getRun(ctx, runId);
  // Seen from some branches only, Claude explains what they see of it (ADR-216).
  if (run.partial && run.reachBranchIds) {
    const outcome = await explainRunForBranches(
      ctx,
      { ...run, summary: run.summary as Record<string, unknown> },
      run.reachBranchIds,
    );
    return outcome;
  }
  return explainRunNow(ctx, runId, (kind) => canSeeKind(ctx, kind));
}

/** Where-clauses for the proposals this person could decide (ADR-142); none: nothing. */
export async function visibleProposalsInTx(
  tx: Tx,
  ctx: TenantContext,
): Promise<Prisma.AgentProposalWhereInput[]> {
  const purchasing = accessibleScope(ctx.grants, "purchasing.manage");
  const foodSafety = accessibleScope(ctx.grants, "foodsafety.record");
  // Each person sees the proposals they could decide (ADR-142).
  const or: Prisma.AgentProposalWhereInput[] = [];
  if (purchasing.all) or.push({ kind: { in: ["PURCHASE_ORDER", "REORDER", "RFQ"] } });
  else if (purchasing.branchIds.length || purchasing.warehouseIds.length) {
    const whs = await tx.warehouse.findMany({
      where: {
        organizationId: ctx.organizationId,
        OR: [{ branchId: { in: purchasing.branchIds } }, { id: { in: purchasing.warehouseIds } }],
      },
      select: { id: true },
    });
    or.push({
      kind: { in: ["PURCHASE_ORDER", "REORDER", "RFQ"] },
      warehouseId: { in: whs.map((w) => w.id) },
    });
  }
  if (hasPermission(ctx.grants, "invoices.manage")) or.push({ kind: "CREDIT_REQUEST" });
  if (foodSafety.all) or.push({ kind: "RAISE_NC" });
  else if (foodSafety.branchIds.length)
    or.push({ kind: "RAISE_NC", branchId: { in: foodSafety.branchIds } });
  if (hasPermission(ctx.grants, "recipes.manage"))
    or.push({ kind: { in: ["PRICE_CHANGE", "RECIPE_CHANGE"] } });
  // New labels, for those who make labels (ADR-206).
  if (hasPermission(ctx.grants, "nutrition.manage") && hasPermission(ctx.grants, "recipes.view"))
    or.push({ kind: "RELABEL" });
  // Payout claims, for those who manage payments (ADR-205).
  if (hasPermission(ctx.grants, "payments.manage")) or.push({ kind: "PAYOUT_CLAIM" });
  // Data fixes, for whoever keeps the catalog (ADR-246).
  if (hasPermission(ctx.grants, "catalog.manage")) or.push({ kind: "DATA_FIX" });
  // Win-back campaigns, for those who manage customers (ADR-182).
  if (hasPermission(ctx.grants, "customers.manage")) or.push({ kind: "WIN_BACK_CAMPAIGN" });
  // Supplier switches, for those who manage suppliers (ADR-181).
  if (hasPermission(ctx.grants, "suppliers.manage"))
    or.push({ kind: { in: ["SUPPLIER_SWITCH", "LEAD_TIME"] } });
  // Till holds, for those who manage the branch's POS (ADR-201).
  const pos = accessibleScope(ctx.grants, "pos.manage");
  if (pos.all) or.push({ kind: "HOLD_TILL" });
  else if (pos.branchIds.length) or.push({ kind: "HOLD_TILL", branchId: { in: pos.branchIds } });
  // Roster reviews, for those who manage the branch's rosters (ADR-178).
  const rosters = accessibleScope(ctx.grants, "rosters.manage");
  if (rosters.all) or.push({ kind: { in: ["ROSTER_REVIEW", "ROSTER_DRAFT"] } });
  else if (rosters.branchIds.length)
    or.push({
      kind: { in: ["ROSTER_REVIEW", "ROSTER_DRAFT"] },
      branchId: { in: rosters.branchIds },
    });
  // Transfers, for those who may move stock out of the source warehouse (ADR-177).
  const transfer = accessibleScope(ctx.grants, "inventory.transfer");
  if (transfer.all) or.push({ kind: "TRANSFER" });
  else if (transfer.branchIds.length || transfer.warehouseIds.length) {
    const whs = await tx.warehouse.findMany({
      where: {
        organizationId: ctx.organizationId,
        OR: [{ branchId: { in: transfer.branchIds } }, { id: { in: transfer.warehouseIds } }],
      },
      select: { id: true },
    });
    or.push({ kind: "TRANSFER", warehouseId: { in: whs.map((w) => w.id) } });
  }
  // Sold out and back on sale, for the menu's or the branch POS's managers (ADR-290).
  if (hasPermission(ctx.grants, "menu.manage") || pos.all) or.push({ kind: "AVAILABILITY" });
  else if (pos.branchIds.length) or.push({ kind: "AVAILABILITY", branchId: { in: pos.branchIds } });
  // Production plans, for those who may produce in the kitchen (ADR-287).
  const production = accessibleScope(ctx.grants, "production.manage");
  if (production.all) or.push({ kind: "PRODUCE" });
  else if (production.branchIds.length || production.warehouseIds.length) {
    const whs = await tx.warehouse.findMany({
      where: {
        organizationId: ctx.organizationId,
        OR: [{ branchId: { in: production.branchIds } }, { id: { in: production.warehouseIds } }],
      },
      select: { id: true },
    });
    or.push({ kind: "PRODUCE", warehouseId: { in: whs.map((w) => w.id) } });
  }
  const followKinds = AGENT_KINDS.filter(
    (k) => hasPermission(ctx.grants, "org.settings.manage") || canRun(k, ctx),
  );
  if (followKinds.length) or.push({ kind: "FOLLOW_UP", agent: { kind: { in: [...followKinds] } } });
  return or;
}

/**
 * The inbox filters the person chose (DECISIONS.md ADR-222), kept only when
 * valid: an agent kind, a kind of proposal, and a branch among those they
 * work in (ADR-212). A branch takes the proposals made for it and those for
 * its warehouses.
 */
async function proposalFilterInTx(
  tx: Tx,
  ctx: TenantContext,
  raw: { agent?: string; kind?: string; branch?: string },
) {
  const agent = AGENT_KINDS.find((k) => k === raw.agent) ?? null;
  const kind = PROPOSAL_KINDS.find((k) => k === raw.kind) ?? null;
  let branch: { id: string; warehouseIds: string[] } | null = null;
  if (typeof raw.branch === "string" && /^[0-9a-f-]{36}$/i.test(raw.branch)) {
    const reach = await reachBranchIdsInTx(tx, ctx);
    if (reach === null || reach.includes(raw.branch)) {
      const b = await tx.branch.findFirst({
        where: { organizationId: ctx.organizationId, id: raw.branch },
        select: { id: true, warehouses: { select: { id: true } } },
      });
      if (b) branch = { id: b.id, warehouseIds: b.warehouses.map((w) => w.id) };
    }
  }
  return { agent, kind, branch };
}

function proposalFilterWhere(f: Awaited<ReturnType<typeof proposalFilterInTx>>) {
  const where: Prisma.AgentProposalWhereInput[] = [];
  if (f.agent) where.push({ agent: { kind: f.agent } });
  if (f.kind) where.push({ kind: f.kind });
  if (f.branch)
    where.push({
      OR: [{ branchId: f.branch.id }, { warehouseId: { in: f.branch.warehouseIds } }],
    });
  return where;
}

/** Proposals the person may decide: those for warehouses they order for. */
export async function listProposals(
  ctx: TenantContext,
  raw: {
    status?: string;
    snoozed?: boolean;
    agent?: string;
    kind?: string;
    branch?: string;
    mine?: boolean;
    /** How many to return, newest first (100; the export takes up to 1,000, ADR-240). */
    limit?: number;
  } = {},
  now = new Date(),
) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const status =
    (["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"] as const).find(
      (s) => s === raw.status,
    ) ?? "OPEN";
  return withTenantTx(ctx.organizationId, async (tx) => {
    const or = await visibleProposalsInTx(tx, ctx);
    // Open ones snoozed by a person are listed apart (ADR-221).
    const snoozedWhere: Prisma.AgentProposalWhereInput = { snoozedUntil: { gt: now } };
    const awakeWhere: Prisma.AgentProposalWhereInput = {
      OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
    };
    const snoozed = status === "OPEN" && raw.snoozed === true;
    // Filters (ADR-222): an agent, a kind of proposal, a branch the person works in.
    const filter = await proposalFilterInTx(tx, ctx, raw);
    const narrow = proposalFilterWhere(filter);
    // Handed to this person (ADR-224).
    if (raw.mine === true) narrow.push({ assignedToUserId: ctx.userId });
    const extra = [...narrow, ...(status === "OPEN" ? [snoozed ? snoozedWhere : awakeWhere] : [])];
    const result = {
      status,
      snoozed,
      filter: {
        agent: filter.agent,
        kind: filter.kind,
        branch: filter.branch?.id ?? null,
        mine: raw.mine === true,
      },
      snoozedCount:
        status === "OPEN" && or.length
          ? await tx.agentProposal.count({
              where: {
                organizationId: ctx.organizationId,
                status,
                AND: [{ OR: or }, ...narrow, snoozedWhere],
              },
            })
          : 0,
      items: or.length
        ? await tx.agentProposal.findMany({
            where: { organizationId: ctx.organizationId, status, AND: [{ OR: or }, ...extra] },
            orderBy: { createdAt: "desc" },
            take: Math.min(Math.max(raw.limit ?? 100, 1), 1000),
            include: {
              agent: { select: { kind: true } },
              // Notes people left on it (ADR-194), oldest first.
              comments: {
                orderBy: { createdAt: "asc" },
                take: MAX_COMMENTS,
                select: {
                  id: true,
                  text: true,
                  createdAt: true,
                  userId: true,
                  user: { select: { name: true } },
                  mentionedUserId: true,
                  mentioned: { select: { name: true } },
                },
              },
            },
          })
        : [],
    };
    // Who each one was handed to (ADR-224), by name.
    const assigneeIds = [
      ...new Set(result.items.flatMap((p) => (p.assignedToUserId ? [p.assignedToUserId] : []))),
    ];
    const users = assigneeIds.length
      ? await tx.user.findMany({
          where: { id: { in: assigneeIds } },
          select: { id: true, name: true },
        })
      : [];
    // What became of the approved ones (ADR-245).
    const outcomes = await outcomesInTx(tx, ctx, result.items);
    return {
      ...result,
      assignees: Object.fromEntries(users.map((u) => [u.id, u.name])),
      outcomes: Object.fromEntries(outcomes),
    };
  });
}

const decideSchema = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    note: z.string().trim().max(500).optional(),
    reason: z.enum(REJECTION_REASONS, { error: "invalidOption" }).optional(),
  })
  // A rejection says why (ADR-152); "other" says it in the note.
  .refine((d) => d.decision === "APPROVE" || d.reason, {
    path: ["reason"],
    error: "required",
  })
  .refine((d) => d.reason !== "OTHER" || d.note, { path: ["note"], error: "required" });

const NC_TEXT = {
  EXPIRED_STOCK: (d: Record<string, string>) => ({
    title: `Expired stock available: ${d.sku} lot ${d.lot}`,
    description: `Lot ${d.lot} of ${d.sku} expired on ${d.expiredOn} and is still available in ${d.warehouses} (${d.quantity}). Raised from an agent proposal.`,
  }),
  CALIBRATION_OVERDUE: (d: Record<string, string>) => ({
    title: `Calibration overdue: ${d.equipment}`,
    description: `${d.equipment} (${d.equipmentName}) is in service past its calibration due date. Raised from an agent proposal.`,
  }),
} as const;

/**
 * Approve or reject a proposal, as the person deciding, with their own
 * permissions (ADR-140, ADR-142):
 * - a draft purchase order is submitted into the approval chain (rejecting cancels it);
 * - suggested order lines become draft orders for the approver to review;
 * - a credit request approves the invoice's match exception with a note of the
 *   credit asked for (not by the person who entered the invoice);
 * - a non-conformance proposal raises the non-conformance at its branch;
 * - a price change adds the dish's new price from the set day.
 * Rejecting the others changes nothing but the proposal. A proposal the agent
 * scheduled (ADR-145) can be decided the same way before it is carried out.
 */
export async function decideProposal(ctx: TenantContext, proposalId: string, raw: unknown) {
  const parsed = decideSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({ where: { organizationId: ctx.organizationId, id: proposalId } }),
  );
  if (!p) throw notFound("Proposal");
  if (p.status !== "OPEN" && p.status !== "SCHEDULED")
    throw businessRuleViolation("PROPOSAL_DECIDED", "This proposal was already decided");
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, p.warehouseId ? [p.warehouseId] : []),
  );
  if (!mayDecide(ctx.grants, p, whBranch)) throw forbidden();
  return applyDecision(ctx, p, parsed.data.decision, parsed.data.note, {
    byAgent: false,
    reason: parsed.data.decision === "REJECT" ? parsed.data.reason : undefined,
  });
}

/**
 * The records the agents stopped proposing after repeated rejections
 * (ADR-155), for the person who could decide them: one entry per record with
 * the latest pausing rejection (the one to lift) and when the pause ends.
 */
export async function pausedProposals(ctx: TenantContext, now = new Date()) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: "REJECTED",
        entityId: { not: null },
        rejectionReason: { in: [...PAUSING_REASONS] },
        pauseLiftedAt: null,
        decidedAt: { gte: new Date(now.getTime() - PAUSE_LOOKBACK_MS) },
      },
      orderBy: { decidedAt: "desc" },
      include: { agent: { select: { kind: true } } },
    }),
  );
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, [
      ...new Set(rows.flatMap((r) => (r.warehouseId ? [r.warehouseId] : []))),
    ]),
  );
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = `${r.agentId}:${r.kind}:${r.entityId}:${r.branchId ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].flatMap((list) => {
    const until = pausedUntil(
      list.map((r) => ({
        reason: r.rejectionReason,
        decidedAt: r.decidedAt,
        pauseLiftedAt: r.pauseLiftedAt,
      })),
      now,
    );
    const latest = list[0];
    if (!until || !mayDecide(ctx.grants, latest, whBranch)) return [];
    return [
      {
        proposalId: latest.id,
        agent: latest.agent.kind as AgentKindCode,
        kind: latest.kind,
        title: latest.title,
        until,
      },
    ];
  });
}

/**
 * Let the agent propose a record again although people rejected it as not
 * needed or already done (ADR-155): for whoever could decide it.
 */
export async function liftProposalPause(ctx: TenantContext, proposalId: string) {
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({ where: { organizationId: ctx.organizationId, id: proposalId } }),
  );
  if (!p) throw notFound("Proposal");
  if (
    p.status !== "REJECTED" ||
    !p.entityId ||
    p.pauseLiftedAt ||
    !p.rejectionReason ||
    !PAUSING_REASONS.has(p.rejectionReason as RejectionReason)
  )
    throw businessRuleViolation("PROPOSAL_NOT_PAUSING", "This rejection does not pause the agent");
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, p.warehouseId ? [p.warehouseId] : []),
  );
  if (!mayDecide(ctx.grants, p, whBranch)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const lifted = await tx.agentProposal.updateMany({
      where: {
        organizationId: ctx.organizationId,
        agentId: p.agentId,
        kind: p.kind,
        entityId: p.entityId,
        branchId: p.branchId,
        status: "REJECTED",
        rejectionReason: { in: [...PAUSING_REASONS] },
        pauseLiftedAt: null,
      },
      data: { pauseLiftedAt: new Date() },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.pause_lifted",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { kind: p.kind, entityId: p.entityId, rejections: lifted.count },
    });
    return { lifted: lifted.count };
  });
}

type ProposalRow = NonNullable<Awaited<ReturnType<Tx["agentProposal"]["findFirst"]>>>;

/** Carry out a decision through the existing services, then record it. */
async function applyDecision(
  ctx: TenantContext,
  p: ProposalRow,
  decision: "APPROVE" | "REJECT",
  note: string | undefined,
  opts: { byAgent: boolean; reason?: RejectionReason },
) {
  const detail = p.detail as Record<string, unknown>;
  let created: string[] = [];
  let outcome: Record<string, unknown> = {};
  let agentKind = "";
  if (p.kind === "PURCHASE_ORDER" && p.entityId) {
    if (decision === "APPROVE") await submitOrder(ctx, p.entityId);
    else await cancelOrder(ctx, p.entityId, { reason: note || "Rejected agent proposal" });
  } else if (decision === "APPROVE" && p.kind === "REORDER" && p.warehouseId) {
    const r = await createOrdersFromPlan(
      ctx,
      p.warehouseId,
      (detail.ruleIds as string[] | undefined) ?? [],
      (detail.basis as "MIN_MAX" | "FORECAST" | undefined) ?? "MIN_MAX",
    );
    created = r.orders.map((o) => o.id);
    outcome = { createdOrders: created };
  } else if (decision === "APPROVE" && p.kind === "CREDIT_REQUEST" && p.entityId) {
    await approveException(ctx, p.entityId, {
      note: `Credit note of ${String(detail.total)} ${String(detail.currency)} requested from ${String(detail.supplier)} for the differences (agent proposal).${note ? ` ${note}` : ""}`.slice(
        0,
        1000,
      ),
    });
  } else if (decision === "APPROVE" && p.kind === "RELABEL" && p.entityId) {
    // A new label waiting for a second person's review (ADR-206). Proposals keyed to
    // the label carry the recipe in their detail (ADR-209); older ones are keyed to it.
    const recipeId = typeof detail.recipeId === "string" ? detail.recipeId : (p.entityId as string);
    const label = await generateLabel(ctx, recipeId);
    outcome = { labelId: label.id, labelNo: label.labelNo };
  } else if (decision === "APPROVE" && p.kind === "HOLD_TILL" && p.entityId) {
    // Hold the till (ADR-201): no new orders until someone counts and closes the shift.
    const d = detail as { openedOn?: string };
    const held = await holdShift(ctx, p.entityId, {
      reason: `Left open since ${String(d.openedOn ?? "")} (agent proposal)`.slice(0, 300),
    });
    outcome = { shiftId: held.shiftId, shift: held.number };
  } else if (decision === "APPROVE" && p.kind === "RAISE_NC" && p.branchId) {
    const d = detail as Record<string, string>;
    const text = NC_TEXT[d.reason as keyof typeof NC_TEXT];
    if (!text)
      throw businessRuleViolation("PROPOSAL_UNKNOWN", "This proposal cannot be carried out");
    const nc = await raiseNonConformance(ctx, {
      branchId: p.branchId,
      severity: d.severity,
      ...text(d),
    });
    outcome = { nonConformanceId: nc.id, nonConformance: nc.number };
  } else if (decision === "APPROVE" && p.kind === "PRICE_CHANGE" && p.entityId) {
    const days = Number(detail.effectiveInDays ?? 1);
    const effectiveFrom = addDays(businessDate(ctx.timeZone), Number.isFinite(days) ? days : 1);
    await addRecipePrice(ctx, p.entityId, {
      price: String(detail.newPrice),
      effectiveFrom,
      note: "Back to the food cost target (agent proposal)",
      idempotencyKey: `agent-proposal:${p.id}`,
    });
    outcome = { effectiveFrom };
  } else if (decision === "APPROVE" && p.kind === "WIN_BACK_CAMPAIGN") {
    // A segment with the agent's conditions and a draft campaign on it (ADR-182).
    const name = `Win-back ${String(detail.day)} ${p.id.slice(-4)}`;
    const segment = await saveSegment(ctx, {
      name,
      description: "Regulars who stopped coming (agent proposal)",
      rules: {
        windowDays: "365",
        minOrders: String(detail.minOrders),
        notVisitedForDays: String(detail.lapsedDays),
        visitedWithinDays: String(detail.lostDays),
        consentOnly: "true",
      },
    });
    const campaign = await saveCampaign(ctx, {
      name,
      channel: String(detail.channel),
      segmentId: segment.id,
      subject: String(detail.subject ?? "") || undefined,
      body: String(detail.message),
      skipIfMessagedWithinDays: "30",
    });
    outcome = { segmentId: segment.id, campaignId: campaign.id };
  } else if (decision === "APPROVE" && p.kind === "SUPPLIER_SWITCH" && p.entityId) {
    // The cheaper supplier becomes the product's preferred source (ADR-181).
    await setPreferredSupplier(ctx, p.entityId, String(detail.toSupplierId));
    outcome = { preferredSet: true };
  } else if (decision === "APPROVE" && p.kind === "ROSTER_DRAFT" && p.branchId) {
    // Next week's shifts as drafts, for the manager to adjust and publish (ADR-296).
    const days = (detail.days ?? []) as Array<{
      day: string;
      shifts: Array<{
        employeeId: string;
        startTime: string;
        endTime: string;
        breakMinutes: number;
        templateId: string | null;
      }>;
    }>;
    let drafted = 0;
    let skipped = 0;
    for (const d of days)
      for (const s of d.shifts)
        try {
          await addShift(ctx, {
            employeeId: s.employeeId,
            branchId: p.branchId,
            day: d.day,
            startTime: s.startTime,
            endTime: s.endTime,
            breakMinutes: String(s.breakMinutes),
            note: "Drafted from the forecast (agent proposal)",
          });
          drafted++;
        } catch (error) {
          // A shift the person may no longer have (overlap, left, on leave) is left out.
          if (!(error instanceof AppError)) throw error;
          skipped++;
        }
    outcome = { drafted, skipped };
  } else if (decision === "APPROVE" && p.kind === "RFQ" && p.warehouseId) {
    // A draft request for quotation to the other suppliers, for a person to send (ADR-295).
    const lines = (detail.lines ?? []) as Array<{
      productId: string;
      quantity: string;
      uomId: string;
    }>;
    const invite = (detail.invite ?? []) as Array<{ supplierId: string }>;
    const rfq = await createRfq(ctx, {
      warehouseId: p.warehouseId,
      title: `Quotes after ${String(detail.supplier)} raised prices`.slice(0, 160),
      note: "Prepared from an agent proposal (supplier prices).",
      idempotencyKey: `agent-proposal:${p.id}`,
    });
    for (const l of lines)
      await addRfqLine(ctx, rfq.id, {
        productId: l.productId,
        quantity: l.quantity,
        uomId: l.uomId,
      });
    for (const i of invite) await inviteRfqSupplier(ctx, rfq.id, { supplierId: i.supplierId });
    outcome = { rfqId: rfq.id, rfq: rfq.number };
  } else if (decision === "APPROVE" && p.kind === "LEAD_TIME" && p.entityId) {
    // The supplier's lead time from what its deliveries took (ADR-291).
    await setSupplierLeadTime(ctx, p.entityId, Number(detail.to));
    outcome = { leadTimeSet: Number(detail.to) };
  } else if (decision === "APPROVE" && p.kind === "AVAILABILITY" && p.branchId && p.entityId) {
    // Off the till at the branch, or back on sale (ADR-290).
    await setSoldOut(ctx, p.entityId, p.branchId, detail.available !== true);
    outcome = { done: detail.available === true ? "BACK" : "SOLD_OUT" };
  } else if (decision === "APPROVE" && p.kind === "PRODUCE" && p.warehouseId) {
    // Planned production orders for the day, for a person to complete (ADR-287).
    const lines = Array.isArray(detail.lines)
      ? (detail.lines as Array<{ recipeId: string; quantity: string }>)
      : [];
    const made: string[] = [];
    const numbers: string[] = [];
    for (const l of lines) {
      const o = await createProductionOrder(ctx, {
        recipeId: l.recipeId,
        warehouseId: p.warehouseId,
        plannedQuantity: l.quantity,
        plannedFor: typeof detail.plannedFor === "string" ? detail.plannedFor : undefined,
        note: "Prep plan (agent proposal)",
        idempotencyKey: `agent-proposal:${p.id}:${l.recipeId}`,
      });
      made.push(o.id);
      numbers.push(o.number);
    }
    outcome = { productionOrderIds: made, productionOrders: numbers };
  } else if (decision === "APPROVE" && p.kind === "TRANSFER" && p.warehouseId) {
    // A draft shipment with the lot, for a person to dispatch (ADR-177).
    const shipment = await withTenantTx(ctx.organizationId, async (tx) => {
      const s = await createShipmentInTx(tx, ctx, {
        fromWarehouseId: p.warehouseId!,
        toWarehouseId: String(detail.toWarehouseId),
        note: `Use before ${String(detail.expiresOn)} (agent proposal)`,
      });
      await addShipmentLineInTx(tx, ctx, s.id, {
        balanceId: String(detail.balanceId),
        quantity: String(detail.quantity),
        uomId: String(detail.uomId),
      });
      return s;
    });
    outcome = { shipmentId: shipment.id, shipment: shipment.number };
  } else if (decision === "APPROVE" && p.kind === "RECIPE_CHANGE" && p.entityId) {
    // A new draft with the swap, for a person to check and activate (ADR-165).
    const r = await bulkReplaceIngredient(ctx, [p.entityId], {
      fromProductId: String(detail.fromProductId),
      toProductId: String(detail.toProductId),
      factor: "1",
    });
    const skip = r.skipped[0]?.reason;
    if (skip)
      throw businessRuleViolation(
        `RECIPE_CHANGE_${skip}`,
        skip === "HAS_DRAFT"
          ? "The dish has an open draft; activate or discard it first"
          : skip === "NOT_USED"
            ? "The dish no longer uses this ingredient"
            : "The new ingredient cannot be measured in the recipe's units",
      );
    outcome = { draftVersionId: r.done[0].versionId };
  }
  await withTenantTx(ctx.organizationId, async (tx) => {
    const done = await tx.agentProposal.updateMany({
      where: {
        organizationId: ctx.organizationId,
        id: p.id,
        status: { in: ["OPEN", "SCHEDULED"] },
      },
      data: {
        status: decision === "APPROVE" ? "APPROVED" : "REJECTED",
        decidedByUserId: ctx.userId,
        decidedAt: new Date(),
        decisionNote: note ?? null,
        rejectionReason: decision === "REJECT" ? (opts.reason ?? null) : null,
        actedByAgent: opts.byAgent,
        ...(Object.keys(outcome).length ? { detail: { ...detail, ...outcome } as Json } : {}),
      },
    });
    if (done.count === 0)
      throw businessRuleViolation("PROPOSAL_DECIDED", "This proposal was already decided");
    agentKind =
      (await tx.agent.findFirst({ where: { id: p.agentId }, select: { kind: true } }))?.kind ?? "";
    await recordAudit(tx, actorOf(ctx), {
      action: opts.byAgent
        ? "agent.action_carried_out"
        : decision === "APPROVE"
          ? "agent.proposal_approved"
          : "agent.proposal_rejected",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: {
        kind: p.kind,
        entityId: p.entityId,
        ...outcome,
        ...(decision === "REJECT" && opts.reason ? { reason: opts.reason } : {}),
      },
    });
  });
  // Metering (ADR-146): what agents did themselves, and what people approved.
  if (opts.byAgent || decision === "APPROVE")
    await recordUsage(
      ctx.organizationId,
      opts.byAgent ? "agent.actions" : "agent.approvals",
      1,
      agentKind,
      ctx.timeZone,
    );
  return { createdOrders: created, outcome };
}

// ─── Acting within limits (ADR-145) ───

const HOUR = 3_600_000;

/** Whether the organization paused every agent action (the kill switch). */
async function actionsPaused(organizationId: string) {
  const org = await withTenantTx(organizationId, (tx) =>
    tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { agentActionsPausedAt: true },
    }),
  );
  return org.agentActionsPausedAt !== null;
}

/**
 * After a run: the new proposals within the agent's limits are scheduled to
 * be carried out after the hold, or at once with no hold. The people who
 * could decide them are told, so they can stop any of them in the inbox.
 */
async function scheduleActions(
  ctx: TenantContext,
  agent: { id: string; settings: Prisma.JsonValue },
  kind: AgentKindCode,
  saved: ReadonlyArray<{
    id: string;
    kind: string;
    detail: Prisma.JsonValue;
    warehouseId: string | null;
  }>,
) {
  const org = ctx.organizationId;
  if (await actionsPaused(org)) return;
  const settings = readSettings(kind, agent.settings) as Record<string, unknown>;
  // What this agent carried out or scheduled in the last 24 hours, for the daily limit.
  const recent = await withTenantTx(org, (tx) =>
    tx.agentProposal.findMany({
      where: {
        organizationId: org,
        agentId: agent.id,
        OR: [
          { status: "SCHEDULED" },
          { actedByAgent: true, decidedAt: { gte: new Date(Date.now() - 24 * HOUR) } },
        ],
      },
      select: { detail: true },
    }),
  );
  const actedToday = recent.reduce((a, r) => {
    const total = (r.detail as { total?: unknown }).total;
    return typeof total === "string" && /^\d+(\.\d+)?$/.test(total) ? a.plus(total) : a;
  }, new Decimal(0));
  const picked = actionsWithinLimits(
    kind,
    settings,
    saved.map((p, index) => ({
      index,
      kind: p.kind,
      detail: p.detail as Record<string, unknown>,
      warehouseId: p.warehouseId,
    })),
    { baseCurrency: ctx.baseCurrency, actedToday },
  ).map((i) => saved[i]);
  // The organization's monthly limit on agent actions (ADR-146), counting what is already scheduled.
  const left = (await usageLeft(org, "agentActionsPerMonth")).left;
  if (left !== null) {
    const scheduled = await withTenantTx(org, (tx) =>
      tx.agentProposal.count({ where: { organizationId: org, status: "SCHEDULED" } }),
    );
    picked.splice(Math.max(left - scheduled, 0));
  }
  if (picked.length === 0) return;
  const hold = Number(settings.holdHours ?? 0);
  if (hold === 0) {
    for (const p of picked) await carryOut(ctx, p.id);
  } else {
    await withTenantTx(org, async (tx) => {
      await tx.agentProposal.updateMany({
        where: { organizationId: org, id: { in: picked.map((p) => p.id) }, status: "OPEN" },
        data: { status: "SCHEDULED", scheduledFor: new Date(Date.now() + hold * HOUR) },
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "agent.actions_scheduled",
        entityType: "agent",
        entityId: agent.id,
        changes: { kind, count: picked.length, holdHours: hold },
      });
    });
  }
  await withTenantTx(org, async (tx) => {
    const rows = await tx.agentProposal.findMany({
      where: { organizationId: org, id: { in: picked.map((p) => p.id) } },
      select: { kind: true, warehouseId: true, branchId: true },
    });
    const whBranch = await warehouseBranchesInTx(
      tx,
      org,
      rows.flatMap((r) => (r.warehouseId ? [r.warehouseId] : [])),
    );
    const users = (await membersWithGrantsInTx(tx, org))
      .filter((m) => rows.some((r) => mayDecide(m.grants, r, whBranch)))
      .map((m) => m.userId);
    await notifyInTx(tx, org, users, {
      kind: "AGENT_ACTIONS",
      params: { count: picked.length, hours: hold },
      link: hold ? "/agents/inbox?status=SCHEDULED" : "/agents/inbox?status=APPROVED",
      dedupeKey: `agent-actions:${picked[0].id}`,
    });
  });
}

/** Carry out one proposal as the agent's person; on failure it goes back to people. */
async function carryOut(ctx: TenantContext, proposalId: string) {
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({ where: { organizationId: ctx.organizationId, id: proposalId } }),
  );
  if (!p || (p.status !== "OPEN" && p.status !== "SCHEDULED")) return "skipped" as const;
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, p.warehouseId ? [p.warehouseId] : []),
  );
  const backToPeople = (why: string) =>
    withTenantTx(ctx.organizationId, (tx) =>
      tx.agentProposal.updateMany({
        where: {
          organizationId: ctx.organizationId,
          id: p.id,
          status: { in: ["OPEN", "SCHEDULED"] },
        },
        data: {
          status: "OPEN",
          detail: { ...(p.detail as object), actionError: why.slice(0, 300) } as Json,
        },
      }),
    );
  if (!mayDecide(ctx.grants, p, whBranch)) {
    await backToPeople("The agent's person may not do this");
    return "returned" as const;
  }
  if (!(await withinLimit(ctx.organizationId, "agentActionsPerMonth"))) {
    await backToPeople("The organization's monthly limit for agent actions is reached");
    return "returned" as const;
  }
  try {
    await applyDecision(ctx, p, "APPROVE", undefined, { byAgent: true });
    return "done" as const;
  } catch (error) {
    await backToPeople(errorText(error));
    return "returned" as const;
  }
}

/**
 * For the job runner: carry out every scheduled action whose hold is over.
 * An agent switched off or no longer acting, a person without access, or a
 * paused organization sends the action back to people instead.
 */
export async function executeDueActions(now = new Date()) {
  const due = await withSystemTx((tx) =>
    tx.agentProposal.findMany({
      where: { status: "SCHEDULED", scheduledFor: { lte: now } },
      select: {
        id: true,
        organizationId: true,
        agent: { select: { enabled: true, autonomy: true, runAsUserId: true } },
        organization: {
          select: {
            slug: true,
            status: true,
            disabledFeatures: true,
            billingPlan: { select: { excludedModules: true } },
            agentActionsPausedAt: true,
          },
        },
      },
      orderBy: { scheduledFor: "asc" },
      take: 200,
    }),
  );
  const counts = { done: 0, returned: 0 };
  for (const d of due) {
    const reopen = (why: string) =>
      withSystemTx((tx) =>
        tx.agentProposal.updateMany({
          where: { id: d.id, status: "SCHEDULED" },
          data: { status: "OPEN" },
        }),
      ).then(() => {
        counts.returned += 1;
        return why;
      });
    const o = d.organization;
    if (
      o.status !== "ACTIVE" ||
      o.agentActionsPausedAt ||
      !featureOn(o, FEATURE) ||
      !d.agent.enabled ||
      d.agent.autonomy !== "ACT" ||
      !d.agent.runAsUserId
    ) {
      await reopen("agent not acting");
      continue;
    }
    const ctx = await withSystemTx((tx) =>
      resolveTenantContext(tx, d.agent.runAsUserId!, o.slug, `agent-act:${d.id}`),
    );
    if (!ctx) {
      await reopen("no access");
      continue;
    }
    const r = await carryOut(ctx, d.id);
    if (r === "done") counts.done += 1;
    else if (r === "returned") counts.returned += 1;
  }
  return counts;
}

/** A person stops a scheduled action: it goes back to the inbox as a proposal. */
export async function stopScheduledAction(ctx: TenantContext, proposalId: string) {
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({ where: { organizationId: ctx.organizationId, id: proposalId } }),
  );
  if (!p) throw notFound("Proposal");
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, p.warehouseId ? [p.warehouseId] : []),
  );
  if (!mayDecide(ctx.grants, p, whBranch)) throw forbidden();
  await withTenantTx(ctx.organizationId, async (tx) => {
    const r = await tx.agentProposal.updateMany({
      where: { organizationId: ctx.organizationId, id: p.id, status: "SCHEDULED" },
      data: { status: "OPEN" },
    });
    if (r.count === 0)
      throw businessRuleViolation("PROPOSAL_NOT_SCHEDULED", "This action is no longer scheduled");
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.action_stopped",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { kind: p.kind },
    });
  });
}

// ─── Comments (ADR-194) ───

/** At most this many notes on one proposal. */
export const MAX_COMMENTS = 30;
const commentSchema = z.object({
  text: z
    .string()
    .default("")
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1, { error: "required" })
    .refine((v) => v.length <= 500, { error: "tooLong" }),
  // A teammate to ask (ADR-196); empty for none.
  mentionUserId: z
    .union([z.literal(""), z.uuid()])
    .optional()
    .transform((v) => v || null),
});

/**
 * Who a note on each of these proposals may name (ADR-196): active members,
 * other than the person writing, who could decide it themselves.
 */
export async function mentionableFor(ctx: TenantContext, proposalIds: readonly string[]) {
  if (!canSeeAgents(ctx) || proposalIds.length === 0) return new Map<string, Mentionable[]>();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const proposals = await tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: [...proposalIds] } },
    });
    const whBranch = await warehouseBranchesInTx(
      tx,
      ctx.organizationId,
      proposals.flatMap((p) => (p.warehouseId ? [p.warehouseId] : [])),
    );
    const members = (await membersWithGrantsInTx(tx, ctx.organizationId)).filter(
      (m) => m.userId !== ctx.userId,
    );
    const users = await tx.user.findMany({
      where: { id: { in: members.map((m) => m.userId) } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    const name = new Map(users.map((u) => [u.id, u.name]));
    return new Map(
      proposals.map((p) => [
        p.id,
        members
          .filter((m) => mayDecide(m.grants, p, whBranch))
          .map((m) => ({ userId: m.userId, name: name.get(m.userId) ?? "" }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      ]),
    );
  });
}
export type Mentionable = { userId: string; name: string };

/**
 * Leave a short note on an open or scheduled proposal (ADR-194), for whoever
 * could decide it: "checking with the supplier", "done by hand". It changes
 * nothing about the proposal. E-mail addresses and phone numbers are removed;
 * notes are never edited.
 */
export async function addProposalComment(ctx: TenantContext, proposalId: string, raw: unknown) {
  const parsed = commentSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { text } = scrubPersonalData(parsed.data.text);
  if (!text.trim())
    throw businessRuleViolation(
      "COMMENT_EMPTY",
      "Nothing is left once contact details are removed",
    );
  const p = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findFirst({ where: { organizationId: ctx.organizationId, id: proposalId } }),
  );
  if (!p) throw notFound("Proposal");
  const whBranch = await withTenantTx(ctx.organizationId, (tx) =>
    warehouseBranchesInTx(tx, ctx.organizationId, p.warehouseId ? [p.warehouseId] : []),
  );
  if (!mayDecide(ctx.grants, p, whBranch)) throw notFound("Proposal");
  if (p.status !== "OPEN" && p.status !== "SCHEDULED")
    throw businessRuleViolation("PROPOSAL_DECIDED", "This proposal was already decided");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const count = await tx.agentProposalComment.count({
      where: { organizationId: ctx.organizationId, proposalId: p.id },
    });
    if (count >= MAX_COMMENTS)
      throw businessRuleViolation(
        "COMMENTS_FULL",
        "This proposal has as many notes as it can take",
        {
          max: MAX_COMMENTS,
        },
      );
    // A teammate asked to look must be able to decide it too (ADR-196).
    const mention = parsed.data.mentionUserId;
    if (mention) {
      const them = (await membersWithGrantsInTx(tx, ctx.organizationId)).find(
        (m) => m.userId === mention,
      );
      if (!them || mention === ctx.userId || !mayDecide(them.grants, p, whBranch))
        throw businessRuleViolation(
          "MENTION_CANNOT_DECIDE",
          "Only someone else who could decide this proposal can be asked",
          { field: "mentionUserId" },
        );
    }
    const c = await tx.agentProposalComment.create({
      data: {
        organizationId: ctx.organizationId,
        proposalId: p.id,
        userId: ctx.userId,
        text,
        mentionedUserId: mention,
      },
      select: { id: true, text: true, createdAt: true, mentionedUserId: true },
    });
    if (mention)
      await notifyInTx(tx, ctx.organizationId, [mention], {
        kind: "AGENT_NOTE_MENTION",
        params: { title: p.title.slice(0, 120) },
        entityType: "agent_proposal",
        entityId: p.id,
        link: `/agents/inbox?status=${p.status}`,
      });
    // The audit records that a note was left, never its text.
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.proposal_commented",
      entityType: "agent_proposal",
      entityId: p.id,
      changes: { kind: p.kind, length: text.length, mentioned: Boolean(mention) },
    });
    return c;
  });
}

/** The kill switch: pause or resume every agent action in the organization. */
export async function setAgentActionsPaused(ctx: TenantContext, paused: boolean) {
  assertPermission(ctx.grants, "org.settings.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: paused
        ? { agentActionsPausedAt: new Date(), agentActionsPausedByUserId: ctx.userId }
        : { agentActionsPausedAt: null, agentActionsPausedByUserId: null },
    });
    // Pausing hands everything scheduled back to people.
    const back = paused
      ? await tx.agentProposal.updateMany({
          where: { organizationId: ctx.organizationId, status: "SCHEDULED" },
          data: { status: "OPEN" },
        })
      : { count: 0 };
    await recordAudit(tx, actorOf(ctx), {
      action: paused ? "agent.actions_paused" : "agent.actions_resumed",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { returnedToInbox: back.count },
    });
    return { paused, returnedToInbox: back.count };
  });
}

export async function agentControls(ctx: TenantContext) {
  if (!canSeeAgents(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: ctx.organizationId },
      select: {
        agentActionsPausedAt: true,
        agentWeekStart: true,
        agentNoteTemplates: true,
        agentNotifyFromHour: true,
        agentNotifyUntilHour: true,
        agentRemindersPausedUntil: true,
        agentRetentionMonths: true,
      },
    });
    return {
      // Months of agent history kept (ADR-257); null keeps everything.
      retentionMonths: org.agentRetentionMonths,
      // Reminders and closing paused until then (ADR-236); null when not paused.
      remindersPausedUntil: org.agentRemindersPausedUntil,
      // When agent notices go out (ADR-225); both null: any time.
      notifyHours: { from: org.agentNotifyFromHour, until: org.agentNotifyUntilHour },
      pausedAt: org.agentActionsPausedAt,
      weekStart: org.agentWeekStart,
      // The organization's own quick notes (ADR-198); empty means the built-in ones.
      noteTemplates: org.agentNoteTemplates,
    };
  });
}

/** Months of agent history the organization keeps (ADR-257); empty keeps everything. */
export const RETENTION_CHOICES = [6, 12, 24, 36, 60, 120] as const;

export async function setAgentRetention(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = z
    .union([
      z.literal("").transform(() => null),
      z.coerce.number().refine((v) => (RETENTION_CHOICES as readonly number[]).includes(v), {
        error: "invalidOption",
      }),
    ])
    .safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const months = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: { agentRetentionMonths: months },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.retention_set",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { months },
    });
  });
}

/**
 * The first day of the agents' week (ADR-173): the weekly digest goes out
 * that day for the week just ended, and the Weekly page uses the same weeks.
 */
export async function setAgentWeekStart(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = z
    .object({
      weekStart: z.coerce
        .number()
        .refine((v) => (WEEK_STARTS as readonly number[]).includes(v), { error: "invalidOption" }),
    })
    .safeParse({ weekStart: raw });
  if (!parsed.success) throw validationFailed(parsed.error);
  const { weekStart } = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: { agentWeekStart: weekStart },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.week_start_set",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { weekStart },
    });
  });
}

/**
 * The hours agent notices go out (DECISIONS.md ADR-225): reminders, health
 * alerts and hand-on notices wait for them; both empty means any time.
 */
export async function setAgentNotifyHours(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const hour = z.union([
    z.literal("").transform(() => null),
    z.coerce.number().int().min(0).max(23),
  ]);
  const parsed = z
    .object({ from: hour, until: hour })
    .refine((h) => (h.from === null) === (h.until === null), {
      path: ["until"],
      error: "required",
    })
    .refine((h) => h.from === null || h.from !== h.until, {
      path: ["until"],
      error: "invalidOption",
    })
    .safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { from, until } = parsed.data;
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: { agentNotifyFromHour: from, agentNotifyUntilHour: until },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.notify_hours_set",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { from, until },
    });
  });
}

/** A pause of reminders and closing may reach at most this many days ahead (ADR-236). */
export const REMINDERS_PAUSE_MAX_DAYS = 60;

/**
 * Pause agent reminders (ADR-217, ADR-232) and the closing of stale proposals
 * (ADR-218) until the start of a chosen day in the organization's time zone,
 * e.g. through a holiday closure; empty resumes them now (DECISIONS.md
 * ADR-236). Proposals, runs and agent actions are not paused.
 */
export async function setAgentRemindersPause(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = z
    .object({
      until: z.union([
        z.literal(""),
        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "invalidDate" }),
      ]),
    })
    .safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { until } = parsed.data;
  const today = businessDate(ctx.timeZone);
  if (until && (until <= today || until > addDays(today, REMINDERS_PAUSE_MAX_DAYS)))
    throw businessRuleViolation(
      "PAUSE_DATE_OUT_OF_RANGE",
      `Choose a day after today, at most ${REMINDERS_PAUSE_MAX_DAYS} days ahead`,
      { field: "until" },
    );
  const pausedUntil = until ? zonedInstant(until, "00:00", ctx.timeZone) : null;
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: { agentRemindersPausedUntil: pausedUntil },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: pausedUntil ? "agent.reminders_paused" : "agent.reminders_resumed",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { until: until || null },
    });
  });
  return { pausedUntil };
}

/** The built-in quick notes in English, used when the organization has none (ADR-198). */
export const BUILT_IN_NOTES_EN = [
  "Checking with the supplier",
  "Done by hand",
  "Waiting for the delivery",
] as const;

/** At most this many quick notes, each at most this long (ADR-198). */
export const MAX_NOTE_TEMPLATES = 10;
export const NOTE_TEMPLATE_LENGTH = 80;

/**
 * The organization's quick-pick notes for agent proposals (ADR-198): one per
 * line, blank lines dropped, duplicates removed; none restores the built-in
 * ones. Settings managers only; audited.
 */
export async function setAgentNoteTemplates(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const lines = String(raw ?? "")
    .split(/\r?\n/)
    .map((l) => scrubPersonalData(l.trim()).text.trim())
    .filter(Boolean);
  const templates = [...new Set(lines)];
  if (templates.length > MAX_NOTE_TEMPLATES)
    throw businessRuleViolation("NOTE_TEMPLATES_TOO_MANY", "At most ten quick notes", {
      field: "noteTemplates",
      max: MAX_NOTE_TEMPLATES,
    });
  if (templates.some((t) => t.length > NOTE_TEMPLATE_LENGTH))
    throw businessRuleViolation("NOTE_TEMPLATE_TOO_LONG", "A quick note is at most 80 characters", {
      field: "noteTemplates",
      max: NOTE_TEMPLATE_LENGTH,
    });
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.organization.update({
      where: { id: ctx.organizationId },
      data: { agentNoteTemplates: templates },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "agent.note_templates_set",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { count: templates.length },
    });
  });
  return templates;
}

/** Choices for the agent settings: warehouses with reorder rules, and branches. */
export async function agentFormOptions(ctx: TenantContext) {
  assertPermission(ctx.grants, "org.settings.manage");
  return withTenantTx(ctx.organizationId, async (tx) => ({
    warehouses: await tx.warehouse.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null, reorderRules: { some: {} } },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
    branches: await tx.branch.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
    // Active members, as a backup for the second reminder (ADR-229).
    members: (
      await tx.organizationMembership.findMany({
        where: { organizationId: ctx.organizationId, status: "ACTIVE", user: { status: "ACTIVE" } },
        select: { user: { select: { id: true, name: true } } },
      })
    )
      .map((m) => m.user)
      .sort((a, b) => a.name.localeCompare(b.name)),
    // Every active warehouse, for the waste & expiry agent (ADR-177).
    stockWarehouses: await tx.warehouse.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
    // Delivery platforms, for their own agreed rates (ADR-207).
    deliveryConnectors: await tx.connector.findMany({
      where: { organizationId: ctx.organizationId, kind: "DELIVERY_ORDERS" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    // Suppliers the replenishment agent can order from, for their own limits (ADR-171).
    suppliers: await tx.supplier.findMany({
      where: { organizationId: ctx.organizationId, products: { some: {} } },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
      take: 100,
    }),
  }));
}
