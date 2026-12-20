import { z } from "zod";
import { Decimal } from "@/lib/decimal";

/**
 * Agent rules (DECISIONS.md ADR-140). Pure: settings per agent kind and the
 * daily close checks, so they are tested without a database.
 */

/** What an agent can propose (the `agent_proposals.kind` check), for filters (ADR-222). */
export const PROPOSAL_KINDS = [
  "PURCHASE_ORDER",
  "REORDER",
  "CREDIT_REQUEST",
  "RAISE_NC",
  "PRICE_CHANGE",
  "RECIPE_CHANGE",
  "FOLLOW_UP",
  "TRANSFER",
  "ROSTER_REVIEW",
  "SUPPLIER_SWITCH",
  "WIN_BACK_CAMPAIGN",
  "HOLD_TILL",
  "PAYOUT_CLAIM",
  "RELABEL",
  "DATA_FIX",
  "PRODUCE",
  "AVAILABILITY",
  "LEAD_TIME",
  "RFQ",
  "ROSTER_DRAFT",
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const AGENT_KINDS = [
  "REPLENISHMENT",
  "DAILY_CLOSE",
  "INVOICE_MATCHING",
  "FOOD_SAFETY",
  "MENU_MARGIN",
  "WASTE_EXPIRY",
  "LABOUR_SALES",
  "SUPPLIER_PRICES",
  "WIN_BACK",
  "DELIVERY_PAYOUTS",
  "ALLERGEN_LABELS",
  "MASTER_DATA",
  "PEOPLE_COMPLIANCE",
  "UTILITIES",
  "USAGE_VARIANCE",
  "GO_LIVE",
  "SUPPLIER_DELIVERY",
  "PREP_PLANNING",
  "SOLD_OUT",
] as const;
export type AgentKindCode = (typeof AGENT_KINDS)[number];
/** Phase 0 stops at drafts: nothing an agent prepares takes effect without a person. */
export const AGENT_AUTONOMY = ["SUGGEST", "DRAFT", "ACT"] as const;
export type AutonomyCode = (typeof AGENT_AUTONOMY)[number];
/**
 * How far each agent may go. Only replenishment has drafts to prepare (draft
 * purchase orders); the others propose, and the approver's action does the
 * work. "Act within limits" (ADR-145) is offered where the action is small and
 * bounded: submitting draft orders up to set amounts, raising
 * non-conformances, and price rises up to a set percent. Invoice matching
 * stays a proposal: accepting supplier differences is a finance decision.
 */
export const AUTONOMY_FOR: Record<AgentKindCode, ReadonlyArray<AutonomyCode>> = {
  REPLENISHMENT: ["SUGGEST", "DRAFT", "ACT"],
  // Holding a till left open may be earned (ADR-201); closing it needs a person's count.
  DAILY_CLOSE: ["SUGGEST", "ACT"],
  // Small credit requests within an amount may be earned (ADR-142, ADR-187).
  INVOICE_MATCHING: ["SUGGEST", "ACT"],
  FOOD_SAFETY: ["SUGGEST", "ACT"],
  MENU_MARGIN: ["SUGGEST", "ACT"],
  // Small transfers within an amount may be earned (ADR-177, ADR-186).
  WASTE_EXPIRY: ["SUGGEST", "ACT"],
  // Who works when is a manager's decision (ADR-178).
  LABOUR_SALES: ["SUGGEST"],
  // A clearly cheaper preferred supplier may be earned (ADR-181, ADR-186).
  SUPPLIER_PRICES: ["SUGGEST", "ACT"],
  // Messaging guests stays a person's decision (ADR-182).
  WIN_BACK: ["SUGGEST"],
  // Claims go to the platform through a person (ADR-205).
  DELIVERY_PAYOUTS: ["SUGGEST"],
  // Making the new label may be earned; it still waits for a second person's review (ADR-209).
  ALLERGEN_LABELS: ["SUGGEST", "ACT"],
  // Merging or archiving products stays a person's (ADR-246).
  MASTER_DATA: ["SUGGEST"],
  // Renewing papers stays HR's work (ADR-253).
  PEOPLE_COMPLIANCE: ["SUGGEST"],
  // Energy use is changed by people on site (ADR-262).
  UTILITIES: ["SUGGEST"],
  // Recounting and checking recipes stays a person's work (ADR-271).
  USAGE_VARIANCE: ["SUGGEST"],
  // Setting up stays a person's work: the agent points to the templates (ADR-283).
  GO_LIVE: ["SUGGEST"],
  // Talking to a supplier stays a person's work (ADR-286).
  SUPPLIER_DELIVERY: ["SUGGEST"],
  // Planned production orders consume nothing until a person completes them (ADR-287).
  PREP_PLANNING: ["SUGGEST", "ACT"],
  // Marking a dish sold out is quick to undo, and needed fast during service (ADR-290).
  SOLD_OUT: ["SUGGEST", "ACT"],
};

/**
 * Why a person rejects an agent proposal (DECISIONS.md ADR-152), so the
 * performance page can show what holds an agent back. OTHER needs a note.
 */
export const REJECTION_REASONS = [
  "NOT_NEEDED",
  "ALREADY_DONE",
  "WRONG_AMOUNT",
  "WRONG_DATA",
  "BAD_TIMING",
  "OTHER",
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export type Severity = "INFO" | "WARNING" | "CRITICAL";
export interface Finding {
  severity: Severity;
  /** Translation key under agents.findings. */
  code: string;
  params: Record<string, string | number>;
  /** A page under the organization to look at, without the /o/{org} prefix. */
  link?: string;
  branchId?: string;
}

const uuid = z.string().uuid();
/** An amount limit in the organization's currency; 0 means nothing is done alone. */
const limitAmount = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,2})?$/)
  .default("0");
/** Hours a scheduled action waits for a person to stop it (0: at once). */
const holdHours = z.coerce.number().int().min(0).max(72);
const perRun = z.coerce.number().int().min(0).max(50);
/** After each run, Claude investigates its critical findings (ADR-149). */
const investigateCritical = z
  .preprocess((v) => v === true || v === "on" || v === "true", z.boolean())
  .default(false);

/**
 * Hours a proposal may wait before the people who could decide it are told,
 * and twice that before settings managers are (ADR-217); 0: never.
 */
const escalateAfterHours = z.coerce.number().int().min(0).max(720).default(24);
/** Open proposals older than this many days are closed as expired; 0: never (ADR-218). */
const expireAfterDays = z.coerce.number().int().min(0).max(365).default(0);
/** Also gets the second reminder (ADR-229); empty: settings managers only. */
const escalateBackupUserId = z.union([z.literal(""), z.uuid()]).default("");

/** A branch's own settings for an agent that works branch by branch (ADR-190). */
const branchOverride = <T extends z.ZodRawShape>(fields: T) =>
  z
    .array(
      z.object({
        branchId: uuid,
        /** Off for this branch: the agent does not look at it. */
        off: z
          .preprocess((v) => v === true || v === "on" || v === "true", z.boolean())
          .default(false),
        /** Its own scheduled run at this local hour, in the branch's time zone (ADR-208). */
        runHour: z.coerce.number().int().min(0).max(23).optional(),
        ...fields,
      }),
    )
    .max(200)
    .refine(
      (l) =>
        new Set(l.map((x) => (x as unknown as { branchId: string }).branchId)).size === l.length,
      { error: "duplicate" },
    )
    .default([]);

export const replenishmentSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Empty: every warehouse with reorder rules the agent may order for. */
  warehouseIds: z.array(uuid).max(200).default([]),
  basis: z.enum(["MIN_MAX", "FORECAST"]).default("MIN_MAX"),
  /** Report products whose forecast error over the last 14 days is above this %; 0: off (ADR-254). */
  forecastErrorPercent: z.coerce.number().int().min(0).max(500).default(50),
  /** Act within limits (ADR-145): submit a draft order up to this total… */
  maxOrderAmount: limitAmount,
  /** …and at most this much a day in all. */
  maxDailyAmount: limitAmount,
  /**
   * Per supplier, a per-order amount in place of maxOrderAmount (ADR-171);
   * 0 means that supplier's orders always wait for a person.
   */
  supplierLimits: z
    .array(
      z.object({
        supplierId: uuid,
        maxOrderAmount: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/),
      }),
    )
    .max(100)
    .refine((l) => new Set(l.map((x) => x.supplierId)).size === l.length, {
      error: "duplicate",
    })
    .default([]),
  /**
   * Per warehouse, a per-order cap on top of the supplier's or general amount
   * (ADR-174): an order must be within both; 0 means that warehouse's orders
   * always wait for a person.
   */
  warehouseLimits: z
    .array(
      z.object({
        warehouseId: uuid,
        maxOrderAmount: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/),
      }),
    )
    .max(200)
    .refine((l) => new Set(l.map((x) => x.warehouseId)).size === l.length, {
      error: "duplicate",
    })
    .default([]),
  holdHours: holdHours.default(4),
});
export type ReplenishmentSettings = z.infer<typeof replenishmentSettings>;

const percent = z.coerce.number().min(0).max(100);
export const dailyCloseSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Empty: every branch the agent may see. */
  branchIds: z.array(uuid).max(200).default([]),
  /** A cash difference above this (absolute, in the branch currency) is reported. */
  cashTolerance: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,2})?$/)
    .default("0"),
  /** Voids above this share of the day's sales are a warning. */
  voidAlertPercent: percent.default(5),
  /** A drop against the same weekday last week above this share is a warning. */
  salesDropPercent: percent.default(30),
  /** Act within limits (ADR-201): hold a till whose shift is open at least this many hours (0: never alone)… */
  holdAfterHours: z.coerce.number().int().min(0).max(720).default(0),
  /** …at most this many a run… */
  maxActionsPerRun: perRun.default(3),
  holdHours: holdHours.default(1),
  /** Branches that are off or use their own thresholds (ADR-190). */
  branchOverrides: branchOverride({
    cashTolerance: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,2})?$/)
      .optional(),
    voidAlertPercent: percent.optional(),
    salesDropPercent: percent.optional(),
  }),
});
export type DailyCloseSettings = z.infer<typeof dailyCloseSettings>;

const money = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,2})?$/)
  .default("0");

export const invoiceMatchingSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** A credit request is proposed only above this amount (invoice currency, before VAT). */
  minCreditAmount: money,
  /** Received goods not invoiced after this many days are reported. */
  uninvoicedAfterDays: z.coerce.number().int().min(1).max(365).default(14),
  /** Invoices read from a photo (ADR-284): a draft left this many days is followed up… */
  photoDraftDays: z.coerce.number().int().min(1).max(60).default(3),
  /** …and a line priced this much off the supplier's price list is reported (%, 0: don't check). */
  priceListTolerancePercent: z.coerce.number().min(0).max(100).default(2),
  /** Act within limits (ADR-187): accept with a credit request up to this (organization currency; 0: never alone)… */
  maxCreditAmount: limitAmount,
  /** …at most this many a run… */
  maxActionsPerRun: perRun.default(3),
  holdHours: holdHours.default(24),
});
export type InvoiceMatchingSettings = z.infer<typeof invoiceMatchingSettings>;

export const foodSafetySettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Empty: every branch the agent may see. */
  branchIds: z.array(uuid).max(200).default([]),
  /** A 30-day compliance score below this is reported. */
  complianceBelowPercent: percent.default(80),
  /** Stock expiring within this many days is reported. */
  expiringWithinDays: z.coerce.number().int().min(0).max(30).default(2),
  /** Temperature readings expected per checkpoint per day (ADR-285; 0: don't check). */
  readingsPerDay: z.coerce.number().int().min(0).max(24).default(2),
  /** Branches that are off or use their own thresholds (ADR-190). */
  branchOverrides: branchOverride({
    complianceBelowPercent: percent.optional(),
    expiringWithinDays: z.coerce.number().int().min(0).max(30).optional(),
  }),
  /** Act within limits (ADR-145): raise at most this many non-conformances a run. */
  maxActionsPerRun: perRun.default(3),
  holdHours: holdHours.default(4),
});
export type FoodSafetySettings = z.infer<typeof foodSafetySettings>;

export const menuMarginSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /**
   * Also propose swapping an ingredient for a cheaper product of the same
   * library food with the same allergen statements (ADR-165). On unless
   * switched off.
   */
  proposeRecipeChanges: z
    .preprocess(
      (v) => (v === undefined ? true : v === true || v === "on" || v === "true"),
      z.boolean(),
    )
    .default(true),
  /** An approved price starts this many days after approval. */
  effectiveInDays: z.coerce.number().int().min(0).max(30).default(1),
  /** Act within limits (ADR-145): a price rise up to this percent… */
  maxIncreasePercent: percent.default(5),
  /** …for at most this many dishes a run. */
  maxActionsPerRun: perRun.default(3),
  holdHours: holdHours.default(24),
});
export type MenuMarginSettings = z.infer<typeof menuMarginSettings>;

export const wasteExpirySettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Empty: every warehouse the agent's person may see stock values for (ADR-177). */
  warehouseIds: z.array(uuid).max(200).default([]),
  /** Lots expiring within this many days are checked against usage. */
  horizonDays: z.coerce.number().int().min(1).max(30).default(7),
  /** Average daily usage is taken over this many days. */
  usageDays: z.coerce.number().int().min(7).max(90).default(28),
  /** A week's waste of a product above its weekly average by more than this percent… */
  wasteIncreasePercent: z.coerce.number().min(0).max(1000).default(100),
  /** …and at least this value (in the warehouse's currency), is reported. */
  minWasteValue: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,2})?$/)
    .default("0"),
  /** Act within limits (ADR-186): a transfer worth up to this (organization currency; 0: never alone)… */
  maxTransferValue: limitAmount,
  /** …at most this many a run… */
  maxActionsPerRun: perRun.default(3),
  holdHours: holdHours.default(4),
});
export type WasteExpirySettings = z.infer<typeof wasteExpirySettings>;

const optionalAmount = z
  .union([z.literal(""), z.null(), z.string().regex(/^\d{1,9}(\.\d{1,2})?$/)])
  .transform((v) => (v ? v : null))
  .default(null);
export const labourSalesSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Empty: every branch the agent's person manages rosters for (ADR-178). */
  branchIds: z.array(uuid).max(200).default([]),
  /** Labour cost above this share of net sales is reported; none: not checked. */
  labourTargetPercent: z
    .union([z.literal(""), z.null(), z.coerce.number().min(0).max(100)])
    .transform((v) => (v === "" || v === null ? null : v))
    .default(null),
  /** Sales per worked staff-hour below this: over-staffed; none: not checked. */
  minSalesPerLabourHour: optionalAmount,
  /** …above this: under-staffed. */
  maxSalesPerLabourHour: optionalAmount,
  /** Weeks of clock-ins and sales the hourly pattern is averaged over. */
  weeks: z.coerce.number().int().min(1).max(8).default(4),
  /** Also propose next week's draft roster from the forecast (ADR-296). */
  draftRoster: z
    .preprocess((v) => v === true || v === "on" || v === "true", z.boolean())
    .default(false),
  /** Branches that are off or use their own targets (ADR-190). */
  branchOverrides: branchOverride({
    labourTargetPercent: z.coerce.number().min(0).max(100).optional(),
    minSalesPerLabourHour: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,2})?$/)
      .optional(),
    maxSalesPerLabourHour: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,2})?$/)
      .optional(),
  }),
});
export type LabourSalesSettings = z.infer<typeof labourSalesSettings>;

export const supplierPricesSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** A receipt price above the 90-day average by more than this percent is reported (ADR-181). */
  priceRisePercent: z.coerce.number().min(0).max(1000).default(10),
  /** Another approved supplier cheaper by at least this percent is proposed as preferred. */
  switchSavingPercent: z.coerce.number().min(0).max(100).default(5),
  /** A rise above this percent proposes asking the other approved suppliers to quote (0 = never, ADR-295). */
  rfqRisePercent: z.coerce.number().min(0).max(1000).default(15),
  /** Prices older than this are not compared. */
  priceAgeDays: z.coerce.number().int().min(7).max(365).default(90),
  /** Act within limits (ADR-186): switch only when the saving is at least this percent… */
  actSavingPercent: z.coerce.number().min(0).max(100).default(10),
  /** …at most this many a run (0: never alone)… */
  maxActionsPerRun: perRun.default(1),
  holdHours: holdHours.default(24),
});
export type SupplierPricesSettings = z.infer<typeof supplierPricesSettings>;

export const winBackSettings = z
  .object({
    investigateCritical,
    escalateAfterHours,
    expireAfterDays,
    escalateBackupUserId,
    /** A regular is lapsed after this many days without a visit (ADR-182)… */
    lapsedDays: z.coerce.number().int().min(7).max(365).default(45),
    /** …and lost (no longer counted) after this many. */
    lostDays: z.coerce.number().int().min(14).max(1095).default(180),
    /** A regular has at least this many paid orders in the last 365 days. */
    minOrders: z.coerce.number().int().min(1).max(1000).default(3),
    channel: z.enum(["SMS", "WHATSAPP", "EMAIL"]).default("SMS"),
    /** The message the campaign draft carries, entered by a person; empty: nothing is proposed. */
    message: z.string().trim().max(2000).default(""),
    subject: z.string().trim().max(150).default(""),
  })
  .refine((s) => s.lostDays > s.lapsedDays, { error: "rangeReversed", path: ["lostDays"] });
export type WinBackSettings = z.infer<typeof winBackSettings>;

export const deliveryPayoutsSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Payout statements imported in this many days are checked (ADR-205). */
  lookbackDays: z.coerce.number().int().min(7).max(365).default(60),
  /** A claim is proposed from this amount (organization currency). */
  minClaimAmount: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,2})?$/)
    .default("1"),
  /** Commission and fees above this share of gross are claimed; none: not checked. */
  agreedCommissionPercent: z
    .union([z.literal(""), z.null(), z.coerce.number().min(0).max(100)])
    .transform((v) => (v === "" || v === null ? null : v))
    .default(null),
  /** A platform's own agreed share, in place of the general one (ADR-207). */
  connectorRates: z
    .array(
      z.object({ connectorId: uuid, agreedCommissionPercent: z.coerce.number().min(0).max(100) }),
    )
    .max(50)
    .refine((l) => new Set(l.map((x) => x.connectorId)).size === l.length, { error: "duplicate" })
    .default([]),
});
export type DeliveryPayoutsSettings = z.infer<typeof deliveryPayoutsSettings>;

export const masterDataSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Report raw materials with no allergen statement at all (ADR-246). */
  checkAllergens: z
    .preprocess((v) => v === undefined || v === true || v === "on" || v === "true", z.boolean())
    .default(true),
  /** Propose a look at products that are likely the same (ADR-246). */
  proposeDuplicates: z
    .preprocess((v) => v === undefined || v === true || v === "on" || v === "true", z.boolean())
    .default(true),
});
export type MasterDataSettings = z.infer<typeof masterDataSettings>;

export const peopleComplianceSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Documents and trainings expiring within this many days are reported (ADR-253). */
  withinDays: z.coerce.number().int().min(1).max(90).default(30),
  /** Also check required trainings, for a person who sees training. */
  includeTraining: z
    .preprocess((v) => v === undefined || v === true || v === "on" || v === "true", z.boolean())
    .default(true),
});
export type PeopleComplianceSettings = z.infer<typeof peopleComplianceSettings>;

export const utilitiesSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Utilities above this share of the month's sales are reported (ADR-262). */
  maxSharePercent: z.coerce.number().min(0.5).max(50).default(6),
  /** A rise this much above the months before, beyond sales growth, is reported. */
  risePercent: z.coerce.number().int().min(5).max(200).default(20),
  /** A jump in use per day between meter readings this much above the readings before (ADR-268); 0 skips meters. */
  meterSpikePercent: z.coerce.number().int().min(0).max(500).default(30),
});
export type UtilitiesSettings = z.infer<typeof utilitiesSettings>;

export const usageVarianceSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Days looked back, ending yesterday (ADR-271). */
  periodDays: z.coerce.number().int().min(1).max(31).default(7),
  /** A product losing more than this percent of its theoretical use without a reason is reported. */
  variancePercent: z.coerce.number().min(1).max(100).default(10),
  /** …and at least this much money; smaller losses are left out. */
  minValue: limitAmount,
});
export type UsageVarianceSettings = z.infer<typeof usageVarianceSettings>;

const checkbox = (fallback: boolean) =>
  z
    .preprocess(
      (v) => (v === undefined ? fallback : v === true || v === "on" || v === "true"),
      z.boolean(),
    )
    .default(fallback);

export const goLiveSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Steps that apply to this organization (ADR-283). */
  checkEmployees: checkbox(true),
  checkFoodSafety: checkbox(true),
  checkBusinessCustomers: checkbox(false),
});
export type GoLiveSettings = z.infer<typeof goLiveSettings>;

export const supplierDeliverySettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Days of receipts looked back (ADR-286). */
  periodDays: z.coerce.number().int().min(7).max(180).default(30),
  /** Fewer receipts than this in the period and a supplier's rates are not judged. */
  minReceipts: z.coerce.number().int().min(1).max(50).default(3),
  onTimePercent: z.coerce.number().min(1).max(100).default(90),
  fillPercent: z.coerce.number().min(1).max(100).default(95),
  rejectPercent: z.coerce.number().min(0).max(100).default(5),
  /** An approved order this many days past its expected date is overdue. */
  overdueDays: z.coerce.number().int().min(0).max(30).default(1),
  /** Propose the measured lead time when it is off by at least this many days (0 = never, ADR-291). */
  leadTimeGapDays: z.coerce.number().int().min(0).max(30).default(1),
});
export type SupplierDeliverySettings = z.infer<typeof supplierDeliverySettings>;

export const prepPlanningSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Days the forecast batches cover, from today (ADR-287, as the production plan). */
  coverDays: z.coerce.number().int().min(1).max(14).default(2),
  /** Also plan what the forecast needs beyond requests and stock levels. */
  useForecast: checkbox(true),
  /** Act within limits: make at most this many kitchens' plans a run (0: never alone)… */
  maxActionsPerRun: perRun.default(0),
  holdHours: holdHours.default(2),
});
export type PrepPlanningSettings = z.infer<typeof prepPlanningSettings>;

export const soldOutSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Off the till when the stock can make fewer units than this (ADR-290). */
  minUnits: z.coerce.number().int().min(1).max(100).default(1),
  /** Back on sale once it can make this many again. */
  backUnits: z.coerce.number().int().min(1).max(500).default(3),
  /** The till shows "N left" on items the stock can make fewer than this of (0 = off, ADR-293). */
  showLeftBelow: z.coerce.number().int().min(0).max(100).default(5),
  /** Act within limits: mark at most this many items a run (0: never alone)… */
  maxActionsPerRun: perRun.default(0),
  holdHours: holdHours.default(0),
});
export type SoldOutSettings = z.infer<typeof soldOutSettings>;

export const allergenLabelsSettings = z.object({
  investigateCritical,
  escalateAfterHours,
  expireAfterDays,
  escalateBackupUserId,
  /** Also report active dishes whose allergens are not established (ADR-206). */
  reportUnknown: z
    .preprocess((v) => v === undefined || v === true || v === "on" || v === "true", z.boolean())
    .default(true),
  /** Act within limits (ADR-209): make at most this many new labels a run (0: never alone)… */
  maxActionsPerRun: perRun.default(0),
  holdHours: holdHours.default(4),
});
export type AllergenLabelsSettings = z.infer<typeof allergenLabelsSettings>;

const SETTINGS = {
  REPLENISHMENT: replenishmentSettings,
  DAILY_CLOSE: dailyCloseSettings,
  INVOICE_MATCHING: invoiceMatchingSettings,
  FOOD_SAFETY: foodSafetySettings,
  MENU_MARGIN: menuMarginSettings,
  WASTE_EXPIRY: wasteExpirySettings,
  LABOUR_SALES: labourSalesSettings,
  SUPPLIER_PRICES: supplierPricesSettings,
  WIN_BACK: winBackSettings,
  DELIVERY_PAYOUTS: deliveryPayoutsSettings,
  ALLERGEN_LABELS: allergenLabelsSettings,
  MASTER_DATA: masterDataSettings,
  PEOPLE_COMPLIANCE: peopleComplianceSettings,
  UTILITIES: utilitiesSettings,
  USAGE_VARIANCE: usageVarianceSettings,
  GO_LIVE: goLiveSettings,
  SUPPLIER_DELIVERY: supplierDeliverySettings,
  PREP_PLANNING: prepPlanningSettings,
  SOLD_OUT: soldOutSettings,
} as const;
type SettingsOf = {
  REPLENISHMENT: ReplenishmentSettings;
  DAILY_CLOSE: DailyCloseSettings;
  INVOICE_MATCHING: InvoiceMatchingSettings;
  FOOD_SAFETY: FoodSafetySettings;
  MENU_MARGIN: MenuMarginSettings;
  WASTE_EXPIRY: WasteExpirySettings;
  LABOUR_SALES: LabourSalesSettings;
  SUPPLIER_PRICES: SupplierPricesSettings;
  WIN_BACK: WinBackSettings;
  DELIVERY_PAYOUTS: DeliveryPayoutsSettings;
  ALLERGEN_LABELS: AllergenLabelsSettings;
  MASTER_DATA: MasterDataSettings;
  PEOPLE_COMPLIANCE: PeopleComplianceSettings;
  UTILITIES: UtilitiesSettings;
  USAGE_VARIANCE: UsageVarianceSettings;
  GO_LIVE: GoLiveSettings;
  SUPPLIER_DELIVERY: SupplierDeliverySettings;
  PREP_PLANNING: PrepPlanningSettings;
  SOLD_OUT: SoldOutSettings;
};

export const settingsSchema = (kind: AgentKindCode) => SETTINGS[kind];

/** Read stored settings, falling back to defaults for anything missing or invalid. */
export function readSettings<K extends AgentKindCode>(kind: K, raw: unknown): SettingsOf[K] {
  const schema = settingsSchema(kind) as unknown as z.ZodType<SettingsOf[K]>;
  const parsed = schema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : schema.parse({});
}

// ─── Daily close ───

export interface BranchDay {
  branchId: string;
  code: string;
  registers: number;
  orders: number;
  sales: Decimal;
  voids: number;
  voidAmount: Decimal;
  refunds: number;
  refundAmount: Decimal;
  /** The same weekday a week earlier; null when the branch had no sales then. */
  salesWeekAgo: Decimal | null;
  /** Shifts opened on or before the day checked and still open. */
  shiftsLeftOpen: Array<{
    register: string;
    openedOn: string;
    /** For a hold proposal (ADR-201). */
    shiftId?: string;
    shift?: string;
    openedAt?: Date;
    held?: boolean;
  }>;
  /** Closed that day with a counted-minus-expected cash difference. */
  cashDifferences: Array<{ register: string; shift: string; difference: Decimal }>;
  /** POS stock shortfalls not posted yet. */
  shortfalls: number;
}

const pct = (part: Decimal, whole: Decimal) =>
  whole.isZero() ? new Decimal(0) : part.dividedBy(whole).times(100);

/**
 * What a manager should look at after the day, per branch, worst first.
 * Nothing is guessed: a missing comparison (no sales a week ago) is not reported.
 */
export function dailyCloseFindings(days: readonly BranchDay[], s: DailyCloseSettings): Finding[] {
  const tolerance = new Decimal(s.cashTolerance);
  const out: Finding[] = [];
  for (const d of days) {
    const base = { branchId: d.branchId };
    for (const sh of d.shiftsLeftOpen)
      out.push({
        ...base,
        severity: "CRITICAL",
        code: "SHIFT_LEFT_OPEN",
        params: { branch: d.code, register: sh.register, date: sh.openedOn },
        link: "pos",
      });
    for (const c of d.cashDifferences)
      if (c.difference.abs().gt(tolerance))
        out.push({
          ...base,
          severity: "WARNING",
          code: c.difference.isNegative() ? "CASH_SHORT" : "CASH_OVER",
          params: {
            branch: d.code,
            register: c.register,
            shift: c.shift,
            amount: c.difference.abs().toFixed(2),
          },
          link: "pos",
        });
    if (d.registers > 0 && d.orders === 0)
      out.push({ ...base, severity: "WARNING", code: "NO_SALES", params: { branch: d.code } });
    if (d.voids > 0) {
      const share = pct(d.voidAmount, d.sales.plus(d.voidAmount));
      out.push({
        ...base,
        severity: share.gt(s.voidAlertPercent) ? "WARNING" : "INFO",
        code: "VOIDS",
        params: {
          branch: d.code,
          count: d.voids,
          amount: d.voidAmount.toFixed(2),
          percent: share.toFixed(1),
        },
        link: "pos",
      });
    }
    if (d.refunds > 0)
      out.push({
        ...base,
        severity: "INFO",
        code: "REFUNDS",
        params: { branch: d.code, count: d.refunds, amount: d.refundAmount.toFixed(2) },
        link: "pos",
      });
    if (d.salesWeekAgo && d.salesWeekAgo.gt(0) && d.orders > 0) {
      const change = d.sales.minus(d.salesWeekAgo).dividedBy(d.salesWeekAgo).times(100);
      if (change.lt(-s.salesDropPercent))
        out.push({
          ...base,
          severity: "WARNING",
          code: "SALES_DROP",
          params: { branch: d.code, percent: change.abs().toFixed(1) },
          link: "reports/sales",
        });
    }
    if (d.shortfalls > 0)
      out.push({
        ...base,
        severity: "WARNING",
        code: "SHORTFALLS",
        params: { branch: d.code, count: d.shortfalls },
        link: "pos/shortfalls",
      });
  }
  const rank: Record<Severity, number> = { CRITICAL: 0, WARNING: 1, INFO: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// ─── Invoice matching ───

export interface ExceptionLine {
  lineNo: number;
  sku: string | null;
  match: string;
  quantity: Decimal;
  quantityBase: Decimal | null;
  unitPrice: Decimal;
  orderedUnitPrice: Decimal | null;
  /** Invoiced beyond what was received and not yet invoiced, in the base unit. */
  quantityVariance: Decimal | null;
  /** (Invoice − order unit price) × quantity. */
  priceVariance: Decimal | null;
}

/**
 * What the supplier billed beyond the order and the receipt, before VAT:
 * price above the order price, plus quantity beyond what was received at the
 * invoiced price. Lines billed below the order price are not netted off —
 * they are the supplier's to correct, not a reason to ask for less credit.
 */
export function creditRequest(lines: readonly ExceptionLine[]) {
  const out: Array<{
    lineNo: number;
    sku: string | null;
    reason: "PRICE" | "QUANTITY";
    amount: Decimal;
  }> = [];
  for (const l of lines) {
    if (l.priceVariance && l.priceVariance.gt(0))
      out.push({ lineNo: l.lineNo, sku: l.sku, reason: "PRICE", amount: l.priceVariance });
    if (l.quantityVariance && l.quantityVariance.gt(0) && l.quantityBase && l.quantityBase.gt(0)) {
      // Back into the invoice line's own unit, at the invoiced price.
      const inUnit = l.quantityVariance.times(l.quantity).dividedBy(l.quantityBase);
      out.push({
        lineNo: l.lineNo,
        sku: l.sku,
        reason: "QUANTITY",
        amount: inUnit.times(l.unitPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      });
    }
  }
  const total = out.reduce((a, l) => a.plus(l.amount), new Decimal(0));
  return { lines: out, total: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP) };
}

// ─── Menu & margin ───

/**
 * The price that brings a dish back to its food cost target, as it is
 * entered: when prices include VAT, the target net price is grossed up by
 * the dish's own entered-to-net ratio. Rounded up to 0.01, so the food cost
 * is never above the target.
 */
export function targetPrice(input: {
  suggestedNet: Decimal;
  entered: Decimal;
  net: Decimal;
  includesTax: boolean;
}): Decimal {
  if (!input.includesTax || input.net.isZero()) return input.suggestedNet;
  return input.suggestedNet
    .times(input.entered)
    .dividedBy(input.net)
    .toDecimalPlaces(2, Decimal.ROUND_UP);
}

// ─── Acting within limits (ADR-145) ───

export interface ActionCandidate {
  index: number;
  kind: string;
  detail: Record<string, unknown>;
  /** The warehouse a purchase order is for (ADR-174). */
  warehouseId?: string | null;
}

/**
 * Which new proposals an agent may carry out itself. Everything else stays
 * a proposal for a person. Nothing is guessed: an amount in another currency
 * than the organization's, or a missing figure, is never within a limit.
 */
export function actionsWithinLimits(
  kind: AgentKindCode,
  settings: Record<string, unknown>,
  candidates: readonly ActionCandidate[],
  context: { baseCurrency: string; actedToday: Decimal },
): number[] {
  const picked: number[] = [];
  if (kind === "REPLENISHMENT") {
    const s = settings as ReplenishmentSettings;
    const general = new Decimal(s.maxOrderAmount);
    // A supplier's own per-order amount wins over the general one (ADR-171).
    const bySupplier = new Map(
      (s.supplierLimits ?? []).map((l) => [l.supplierId, new Decimal(l.maxOrderAmount)]),
    );
    const byWarehouse = new Map(
      (s.warehouseLimits ?? []).map((l) => [l.warehouseId, new Decimal(l.maxOrderAmount)]),
    );
    let left = new Decimal(s.maxDailyAmount).minus(context.actedToday);
    for (const c of candidates) {
      if (c.kind !== "PURCHASE_ORDER" || c.detail.currency !== context.baseCurrency) continue;
      if (typeof c.detail.total !== "string" || !/^\d+(\.\d+)?$/.test(c.detail.total)) continue;
      const total = new Decimal(c.detail.total);
      const supplierId = typeof c.detail.supplierId === "string" ? c.detail.supplierId : "";
      const perOrder = bySupplier.get(supplierId) ?? general;
      // The warehouse's own cap applies as well (ADR-174).
      const cap = c.warehouseId ? byWarehouse.get(c.warehouseId) : undefined;
      if (total.isZero() || total.gt(perOrder) || total.gt(left)) continue;
      if (cap && total.gt(cap)) continue;
      left = left.minus(total);
      picked.push(c.index);
    }
    return picked;
  }
  if (kind === "FOOD_SAFETY") {
    const s = settings as FoodSafetySettings;
    return candidates
      .filter((c) => c.kind === "RAISE_NC")
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "SOLD_OUT") {
    const s = settings as SoldOutSettings;
    return candidates
      .filter((c) => c.kind === "AVAILABILITY")
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "PREP_PLANNING") {
    const s = settings as PrepPlanningSettings;
    return candidates
      .filter((c) => c.kind === "PRODUCE")
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "ALLERGEN_LABELS") {
    const s = settings as AllergenLabelsSettings;
    return candidates
      .filter((c) => c.kind === "RELABEL")
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "DAILY_CLOSE") {
    const s = settings as DailyCloseSettings;
    return candidates
      .filter(
        (c) =>
          c.kind === "HOLD_TILL" &&
          s.holdAfterHours > 0 &&
          typeof c.detail.hoursOpen === "number" &&
          c.detail.hoursOpen >= s.holdAfterHours,
      )
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "INVOICE_MATCHING") {
    const s = settings as InvoiceMatchingSettings;
    const cap = new Decimal(s.maxCreditAmount);
    return candidates
      .filter(
        (c) =>
          c.kind === "CREDIT_REQUEST" &&
          cap.gt(0) &&
          c.detail.currency === context.baseCurrency &&
          typeof c.detail.total === "string" &&
          /^\d+(\.\d+)?$/.test(c.detail.total) &&
          !new Decimal(c.detail.total).gt(cap),
      )
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "WASTE_EXPIRY") {
    const s = settings as WasteExpirySettings;
    const cap = new Decimal(s.maxTransferValue);
    return candidates
      .filter(
        (c) =>
          c.kind === "TRANSFER" &&
          c.detail.currency === context.baseCurrency &&
          typeof c.detail.value === "string" &&
          /^\d+(\.\d+)?$/.test(c.detail.value) &&
          !new Decimal(c.detail.value).gt(cap) &&
          cap.gt(0),
      )
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "SUPPLIER_PRICES") {
    const s = settings as SupplierPricesSettings;
    return candidates
      .filter(
        (c) =>
          c.kind === "SUPPLIER_SWITCH" &&
          typeof c.detail.saving === "string" &&
          /^\d+(\.\d+)?$/.test(c.detail.saving) &&
          !new Decimal(c.detail.saving).lt(s.actSavingPercent),
      )
      .slice(0, s.maxActionsPerRun)
      .map((c) => c.index);
  }
  if (kind === "MENU_MARGIN") {
    const s = settings as MenuMarginSettings;
    for (const c of candidates) {
      if (picked.length >= s.maxActionsPerRun) break;
      if (c.kind !== "PRICE_CHANGE") continue;
      const price = Number(c.detail.price);
      const next = Number(c.detail.newPrice);
      if (!(price > 0) || !(next > price)) continue;
      const rise = new Decimal(String(c.detail.newPrice))
        .dividedBy(String(c.detail.price))
        .minus(1)
        .times(100);
      if (rise.lte(s.maxIncreasePercent)) picked.push(c.index);
    }
    return picked;
  }
  return picked;
}
