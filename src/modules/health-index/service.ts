import "server-only";
import { Decimal } from "@/lib/decimal";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import { OWNER_ROLE_KEY } from "@/modules/access/permissions";
import { goLiveFacts } from "@/modules/agents/go-live";
import { goLiveSteps } from "@/modules/agents/go-live-rules";
import { readSettings } from "@/modules/agents/rules";
import { foodCostReport } from "@/modules/analytics/service";
import { expiringStockValue } from "@/modules/analytics/stock";
import { usageReport } from "@/modules/analytics/usage";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { branchCompliance } from "@/modules/foodsafety/compliance";
import { labOutOfSpec } from "@/modules/foodsafety/lab";
import { listNonConformances } from "@/modules/foodsafety/nonconformances";
import { listAudits } from "@/modules/foodsafety/quality";
import { requirementSummary } from "@/modules/foodsafety/requirements";
import { listScars } from "@/modules/foodsafety/scar";
import { checklistsOnTime } from "@/modules/foodsafety/schedules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { trainingCompliance } from "@/modules/learning/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { resolveTenantContext } from "@/modules/tenancy/context";

import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { forbidden, validationFailed } from "@/server/errors";
import {
  aggregate,
  DEFAULT_WEIGHTS,
  DIMENSIONS,
  lowerIsBetter,
  recommendations,
  settingsSchema,
  shareScore,
  THRESHOLDS,
  type Alert,
  type Dimension,
  type Measure,
  answersSchema,
  ANSWER_VALID_DAYS,
  QUESTION_KEYS,
  QUESTIONS_VERSION,
  selfAssessmentMeasure,
  type Answer,
  type QuestionKey,
} from "./rules";

/**
 * Food Business Health Index (DECISIONS.md ADR-315): eight dimensions scored
 * from the organization's own records, read through the services that own
 * them. It is worked out as the organization (with an owner's access), so
 * everyone allowed to see it sees the same index, and it never changes data
 * other than its own snapshots.
 */

/** Days the period measures look back over. */
export const PERIOD_DAYS = 30;
/** Days back for audits, lab results and deliveries. */
export const LONG_DAYS = 90;

/** Settings managers see the index: it spans every area of the business. */
export const canSeeHealthIndex = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "org.settings.manage");

/** The organization as its first active owner: the access the index is worked out with. */
async function organizationContext(organizationId: string, slug: string) {
  const owner = await withSystemTx((tx) =>
    tx.organizationMembership.findFirst({
      where: {
        organizationId,
        status: "ACTIVE",
        user: { status: "ACTIVE" },
        roles: { some: { role: { key: OWNER_ROLE_KEY }, scopeType: "ORGANIZATION" } },
      },
      orderBy: { createdAt: "asc" },
      select: { userId: true },
    }),
  );
  if (!owner) return null;
  return withSystemTx((tx) => resolveTenantContext(tx, owner.userId, slug, "health-index"));
}

export async function healthIndexSettings(organizationId: string) {
  const row = await withTenantTx(organizationId, (tx) =>
    tx.healthIndexSettings.findUnique({ where: { organizationId } }),
  );
  const stored = (row?.weights ?? {}) as Partial<Record<Dimension, number>>;
  const weights = Object.fromEntries(
    DIMENSIONS.map((d) => [d, typeof stored[d] === "number" ? stored[d] : DEFAULT_WEIGHTS[d]]),
  ) as Record<Dimension, number>;
  return {
    weights,
    notApplicable: (row?.notApplicable ?? []).filter((d): d is Dimension =>
      (DIMENSIONS as readonly string[]).includes(d),
    ),
    foodCostTarget: row?.foodCostTarget ?? null,
    customized: Boolean(row),
  };
}

const pct = (n: number | null) => (n === null ? null : `${n}%`);

/** Every measure, the critical alerts and the money at stake, as the organization. */
async function gather(ctx: TenantContext, foodCostTarget: Decimal | null) {
  const org = ctx.organizationId;
  const today = businessDate(ctx.timeZone);
  const from = addDays(today, -(PERIOD_DAYS - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(PERIOD_DAYS - 1));
  const longSince = new Date(`${addDays(today, -(LONG_DAYS - 1))}T00:00:00Z`);
  const todayDate = new Date(`${today}T00:00:00Z`);
  const measures: Measure[] = [];
  const alerts: Alert[] = [];

  // ── Food safety and quality ──
  const [compliance, checklists, ncs, audits, lab] = await Promise.all([
    branchCompliance(ctx, { days: PERIOD_DAYS }),
    checklistsOnTime(ctx, 7),
    listNonConformances(ctx, { open: true }),
    listAudits(ctx),
    labOutOfSpec(ctx, LONG_DAYS),
  ]);
  const branchScores = compliance.branches
    .map((b) => b.overall)
    .filter((x): x is number => x !== null);
  const fsScore = branchScores.length
    ? new Decimal(branchScores.reduce((a, b) => a + b, 0))
        .div(branchScores.length)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber()
    : null;
  measures.push({
    key: "FS_COMPLIANCE",
    score: fsScore,
    figure: pct(fsScore),
    missing: fsScore === null ? "noRecords" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/compliance",
    days: PERIOD_DAYS,
  });
  const onTime = shareScore(checklists.onTime, checklists.due);
  measures.push({
    key: "FS_CHECKLISTS_ON_TIME",
    score: onTime,
    figure: onTime === null ? null : `${checklists.onTime} / ${checklists.due}`,
    missing: onTime === null ? "noSchedules" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/checklists",
    days: 7,
  });
  const late = ncs.filter(
    (n) => n.overdue > 0 || n.response.responseLate || n.response.resolveLate,
  );
  // No open non-conformance counts only where food safety is being recorded at all.
  const capa = ncs.length
    ? shareScore(ncs.length - late.length, ncs.length)
    : fsScore === null
      ? null
      : 100;
  measures.push({
    key: "FS_CAPA_ON_TIME",
    score: capa,
    figure: capa === null ? null : `${ncs.length - late.length} / ${ncs.length}`,
    missing: capa === null ? "noRecords" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/non-conformances",
  });
  const recent = audits.filter(
    (a) => a.status === "COMPLETED" && a.completedAt !== null && a.completedAt >= longSince,
  );
  const scored = recent.filter((a) => a.score !== null);
  const auditScore = scored.length
    ? scored
        .reduce((n, a) => n.plus(a.score!.toString()), new Decimal(0))
        .div(scored.length)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber()
    : null;
  measures.push({
    key: "FS_AUDIT_SCORE",
    score: auditScore,
    figure: pct(auditScore),
    missing: auditScore === null ? "noAudits" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/audits",
    days: LONG_DAYS,
  });
  const criticalNcs = ncs.filter((n) => n.severity === "CRITICAL").length;
  if (criticalNcs)
    alerts.push({
      key: "CRITICAL_NCS",
      count: criticalNcs,
      dimension: "FOOD_SAFETY",
      link: "food-safety/non-conformances",
    });
  const knocked = scored.filter((a) => a.knockedOut).length;
  if (knocked)
    alerts.push({
      key: "AUDIT_KNOCKOUT",
      count: knocked,
      dimension: "FOOD_SAFETY",
      link: "food-safety/audits",
    });
  const criticalFindings = recent.reduce(
    (n, a) => n + (a.counts.find((c) => c.severity === "CRITICAL")?.count ?? 0),
    0,
  );
  if (criticalFindings)
    alerts.push({
      key: "AUDIT_CRITICAL_FINDINGS",
      count: criticalFindings,
      dimension: "FOOD_SAFETY",
      link: "food-safety/audits",
    });
  if (lab.failed)
    alerts.push({
      key: "LAB_OUT_OF_SPEC",
      count: lab.failed,
      dimension: "FOOD_SAFETY",
      link: "food-safety/lab-samples",
    });

  // ── Regulatory compliance ──
  const reqs = await requirementSummary(ctx);
  const verified = reqs.total - reqs.drafts - reqs.reviewDue;
  const reqScore = shareScore(verified, reqs.total);
  measures.push({
    key: "REG_REQUIREMENTS_VERIFIED",
    score: reqScore,
    figure: reqScore === null ? null : `${verified} / ${reqs.total}`,
    missing: reqScore === null ? "noRequirements" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/requirements",
  });
  const controlled = await withTenantTx(org, async (tx) => {
    const [docs, plans] = await Promise.all([
      tx.fsDocumentVersion.findMany({
        where: { organizationId: org, status: "APPROVED", supersededAt: null },
        select: { reviewDueOn: true },
      }),
      tx.haccpPlan.findMany({
        where: { organizationId: org, status: "APPROVED", supersededAt: null },
        select: { reviewDueOn: true },
      }),
    ]);
    return [...docs, ...plans];
  });
  const inReview = controlled.filter((d) => !d.reviewDueOn || d.reviewDueOn >= todayDate).length;
  const docScore = shareScore(inReview, controlled.length);
  measures.push({
    key: "REG_DOCUMENTS_IN_REVIEW",
    score: docScore,
    figure: docScore === null ? null : `${inReview} / ${controlled.length}`,
    missing: docScore === null ? "noDocuments" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/documents",
  });
  // The compliance action plan (ADR-317): open actions not past their date.
  const plan = await withTenantTx(org, async (tx) => {
    const [open, ever] = await Promise.all([
      tx.complianceAction.findMany({
        where: { organizationId: org, status: "OPEN" },
        select: { dueOn: true },
      }),
      tx.complianceAction.count({ where: { organizationId: org } }),
    ]);
    return { open, ever };
  });
  const onTrack = plan.open.filter((a) => a.dueOn >= todayDate).length;
  const planScore = plan.open.length
    ? shareScore(onTrack, plan.open.length)
    : plan.ever
      ? 100
      : null;
  measures.push({
    key: "REG_ACTIONS_ON_TIME",
    score: planScore,
    figure: planScore === null ? null : `${onTrack} / ${plan.open.length}`,
    missing: planScore === null ? "noActions" : undefined,
    provenance: "CALCULATED",
    link: "food-safety/regulatory",
  });

  // ── Financial performance ──
  const [cost, prevCost] = await Promise.all([
    foodCostReport(ctx, { from, to: today }),
    foodCostReport(ctx, { from: prevFrom, to: prevTo }),
  ]);
  const costPct = cost.total.foodCost === null ? null : cost.total.foodCost.times(100);
  const overTarget =
    costPct === null || foodCostTarget === null ? null : costPct.minus(foodCostTarget);
  const costScore = lowerIsBetter(
    overTarget,
    THRESHOLDS.FOOD_COST_OVER_TARGET.good,
    THRESHOLDS.FOOD_COST_OVER_TARGET.poor,
  );
  measures.push({
    key: "FIN_FOOD_COST_VS_TARGET",
    score: costScore,
    figure:
      costPct === null || foodCostTarget === null
        ? null
        : `${costPct.toDecimalPlaces(1).toFixed(1)}% / ${new Decimal(foodCostTarget).toFixed(1)}%`,
    missing: costPct === null ? "noSales" : foodCostTarget === null ? "noTarget" : undefined,
    provenance: "CALCULATED",
    link: "reports/food-cost",
    days: PERIOD_DAYS,
  });
  const drop =
    cost.total.foodCost === null || prevCost.total.foodCost === null
      ? null
      : cost.total.foodCost.minus(prevCost.total.foodCost).times(100);
  const marginScore = lowerIsBetter(drop, THRESHOLDS.MARGIN_DROP.good, THRESHOLDS.MARGIN_DROP.poor);
  measures.push({
    key: "FIN_GROSS_MARGIN_TREND",
    score: marginScore,
    figure: drop === null ? null : `${drop.neg().toDecimalPlaces(1).toFixed(1)} pts`,
    missing: drop === null ? "noTwoPeriods" : undefined,
    provenance: "CALCULATED",
    link: "reports/food-cost",
    days: PERIOD_DAYS * 2,
  });

  // ── Supply chain ──
  const supply = await withTenantTx(org, async (tx) => {
    const [receipts, supplierDocs, scarsYear] = await Promise.all([
      tx.goodsReceipt.findMany({
        where: {
          organizationId: org,
          status: "POSTED",
          receivedAt: { gte: longSince },
          purchaseOrder: { expectedOn: { not: null } },
        },
        select: { receivedAt: true, purchaseOrder: { select: { expectedOn: true } } },
      }),
      tx.supplierDocument.findMany({
        where: {
          organizationId: org,
          archivedAt: null,
          expiresOn: { not: null },
          supplier: { archivedAt: null },
        },
        select: { expiresOn: true },
      }),
      tx.supplierCorrectiveRequest.count({
        where: {
          organizationId: org,
          requestedAt: { gte: new Date(Date.now() - 365 * 86_400_000) },
        },
      }),
    ]);
    return { receipts, supplierDocs, scarsYear };
  });
  // On time: received by the end of the expected day.
  const onTimeReceipts = supply.receipts.filter(
    (r) => r.receivedAt.getTime() < r.purchaseOrder.expectedOn!.getTime() + 86_400_000,
  ).length;
  const delivery = shareScore(onTimeReceipts, supply.receipts.length);
  measures.push({
    key: "SC_DELIVERIES_ON_TIME",
    score: delivery,
    figure: delivery === null ? null : `${onTimeReceipts} / ${supply.receipts.length}`,
    missing: delivery === null ? "noDeliveries" : undefined,
    provenance: "CALCULATED",
    link: "reports/suppliers",
    days: LONG_DAYS,
  });
  const validDocs = supply.supplierDocs.filter((d) => d.expiresOn! >= todayDate).length;
  const docsScore = shareScore(validDocs, supply.supplierDocs.length);
  measures.push({
    key: "SC_SUPPLIER_DOCUMENTS_VALID",
    score: docsScore,
    figure: docsScore === null ? null : `${validDocs} / ${supply.supplierDocs.length}`,
    missing: docsScore === null ? "noSupplierDocuments" : undefined,
    provenance: "CALCULATED",
    link: "suppliers",
  });
  const openScars = await listScars(ctx, { open: true });
  const scarsLate = openScars.filter((s) => s.overdue).length;
  const scarScore = openScars.length
    ? shareScore(openScars.length - scarsLate, openScars.length)
    : supply.scarsYear
      ? 100
      : null;
  measures.push({
    key: "SC_SCARS_ON_TIME",
    score: scarScore,
    figure: scarScore === null ? null : `${openScars.length - scarsLate} / ${openScars.length}`,
    missing: scarScore === null ? "noScars" : undefined,
    provenance: "CALCULATED",
    link: "suppliers/corrective-requests",
  });

  // ── Operational excellence ──
  const usage = await usageReport(ctx, { from, to: today });
  const variance = usage.total.variancePercent;
  const usageScore = lowerIsBetter(
    variance === null ? null : variance.abs(),
    THRESHOLDS.USAGE_VARIANCE.good,
    THRESHOLDS.USAGE_VARIANCE.poor,
  );
  measures.push({
    key: "OPS_USAGE_VARIANCE",
    score: usageScore,
    figure: variance === null ? null : `${variance.toDecimalPlaces(1).toFixed(1)}%`,
    missing: variance === null ? "noUsage" : undefined,
    provenance: "CALCULATED",
    link: "reports/usage",
    days: PERIOD_DAYS,
  });
  const proposals = await withTenantTx(org, (tx) =>
    tx.agentProposal.findMany({
      where: {
        organizationId: org,
        createdAt: {
          gte: new Date(`${from}T00:00:00Z`),
          lt: new Date(Date.now() - 3 * 86_400_000),
        },
      },
      select: { decidedAt: true },
    }),
  );
  const decided = proposals.filter((p) => p.decidedAt !== null).length;
  const decidedScore = shareScore(decided, proposals.length);
  measures.push({
    key: "OPS_PROPOSALS_DECIDED",
    score: decidedScore,
    figure: decidedScore === null ? null : `${decided} / ${proposals.length}`,
    missing: decidedScore === null ? "noProposals" : undefined,
    provenance: "CALCULATED",
    link: "agents/inbox",
    days: PERIOD_DAYS,
  });

  // ── People and competency ──
  const training = await trainingCompliance(ctx);
  const trained = training.compliant + training.expiring;
  const trainScore = shareScore(trained, training.required);
  measures.push({
    key: "PEOPLE_TRAINING",
    score: trainScore,
    figure: trainScore === null ? null : `${trained} / ${training.required}`,
    missing: trainScore === null ? "noTraining" : undefined,
    provenance: "CALCULATED",
    link: "hr/learning",
  });
  const papers = await withTenantTx(org, (tx) =>
    tx.employeeDocument.findMany({
      where: { organizationId: org, expiresOn: { not: null }, employee: { status: "ACTIVE" } },
      orderBy: { createdAt: "desc" },
      select: { employeeId: true, type: true, expiresOn: true },
    }),
  );
  // The latest document of each type per employee: a renewed one replaces the old.
  const latest = new Map<string, Date>();
  for (const d of papers) {
    const k = `${d.employeeId}:${d.type}`;
    if (!latest.has(k)) latest.set(k, d.expiresOn!);
  }
  const validPapers = [...latest.values()].filter((d) => d >= todayDate).length;
  const papersScore = shareScore(validPapers, latest.size);
  measures.push({
    key: "PEOPLE_DOCUMENTS_VALID",
    score: papersScore,
    figure: papersScore === null ? null : `${validPapers} / ${latest.size}`,
    missing: papersScore === null ? "noEmployeeDocuments" : undefined,
    provenance: "CALCULATED",
    link: "hr/employees",
  });

  // ── Sustainability and waste ──
  const wasteShare =
    cost.total.net === null || cost.total.net.isZero()
      ? null
      : cost.total.waste.div(cost.total.net).times(100);
  const wasteScore = lowerIsBetter(
    wasteShare,
    THRESHOLDS.WASTE_SHARE.good,
    THRESHOLDS.WASTE_SHARE.poor,
  );
  measures.push({
    key: "SUS_WASTE_SHARE",
    score: wasteScore,
    figure: wasteShare === null ? null : `${wasteShare.toDecimalPlaces(1).toFixed(1)}%`,
    missing: wasteShare === null ? "noSales" : undefined,
    provenance: "CALCULATED",
    link: "reports/waste",
    days: PERIOD_DAYS,
  });

  // ── Digital maturity ──
  const steps = goLiveSteps(await goLiveFacts(ctx), readSettings("GO_LIVE", {}));
  const done = steps.filter((s) => s.done).length;
  const goLive = shareScore(done, steps.length);
  measures.push({
    key: "DIG_GO_LIVE",
    score: goLive,
    figure: goLive === null ? null : `${done} / ${steps.length}`,
    provenance: "CALCULATED",
    link: "agents/overview",
  });

  // Money at stake, from the records (calculated, not a forecast of savings).
  const expiring = await expiringStockValue(ctx, 7);
  const impacts = {
    currency: ctx.baseCurrency,
    waste: cost.total.waste.toFixed(2),
    expiringStock: expiring.value.toFixed(2),
  };
  // The organization's own assessment of its practices (ADR-316), one measure per dimension.
  const answers = await latestAnswers(org);
  for (const d of DIMENSIONS) measures.push(selfAssessmentMeasure(d, answers));
  return { today, measures, alerts, impacts, answers };
}

/** The index now, with its settings, alerts, recommendations and trend. */
export async function healthIndex(ctx: TenantContext) {
  if (!canSeeHealthIndex(ctx)) throw forbidden();
  const settings = await healthIndexSettings(ctx.organizationId);
  const asOrg = await organizationContext(ctx.organizationId, ctx.organizationSlug);
  if (!asOrg) throw forbidden("The organization has no active owner");
  const g = await gather(asOrg, settings.foodCostTarget);
  const result = aggregate(g.measures, settings.weights, settings.notApplicable);
  const history = await withTenantTx(ctx.organizationId, (tx) =>
    tx.healthIndexSnapshot.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { day: "desc" },
      take: 12,
      select: { day: true, overall: true, evidence: true, alerts: true },
    }),
  );
  return {
    ...result,
    asOf: g.today,
    calculatedAt: new Date(),
    alerts: g.alerts,
    recommendations: recommendations(result, currentPractices(g.answers)),
    impacts: g.impacts,
    settings,
    history: history.reverse().map((h) => ({ ...h, overall: h.overall?.toNumber() ?? null })),
  };
}

/** Save today's index for the trend (one snapshot a day; later ones replace it). */
async function snapshotFor(organizationId: string, slug: string) {
  const asOrg = await organizationContext(organizationId, slug);
  if (!asOrg) return false;
  const settings = await healthIndexSettings(organizationId);
  const g = await gather(asOrg, settings.foodCostTarget);
  const r = aggregate(g.measures, settings.weights, settings.notApplicable);
  const data = {
    overall: r.overall,
    evidence: r.evidence,
    alerts: g.alerts.length,
    dimensions: Object.fromEntries(r.dimensions.map((d) => [d.dimension, d.score])),
  };
  await withTenantTx(organizationId, (tx) =>
    tx.healthIndexSnapshot.upsert({
      where: { organizationId_day: { organizationId, day: new Date(`${g.today}T00:00:00Z`) } },
      create: { organizationId, day: new Date(`${g.today}T00:00:00Z`), ...data },
      update: data,
    }),
  );
  return true;
}

export async function recordHealthSnapshot(ctx: TenantContext) {
  if (!canSeeHealthIndex(ctx)) throw forbidden();
  await snapshotFor(ctx.organizationId, ctx.organizationSlug);
}

/** The daily job: today's snapshot for every active organization. */
export async function snapshotAllHealthIndexes() {
  const orgs = await withSystemTx((tx) =>
    tx.organization.findMany({ where: { status: "ACTIVE" }, select: { id: true, slug: true } }),
  );
  let saved = 0;
  for (const o of orgs) if (await snapshotFor(o.id, o.slug)) saved += 1;
  return { organizations: orgs.length, saved };
}

export async function saveHealthIndexSettings(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  const weights = Object.fromEntries(DIMENSIONS.map((d) => [d, v[d] as number]));
  await withTenantTx(ctx.organizationId, async (tx) => {
    const data = {
      weights,
      notApplicable: v.notApplicable,
      foodCostTarget: v.foodCostTarget === null ? null : new Decimal(v.foodCostTarget).toFixed(2),
      updatedByUserId: ctx.userId,
    };
    await tx.healthIndexSettings.upsert({
      where: { organizationId: ctx.organizationId },
      create: { organizationId: ctx.organizationId, ...data },
      update: data,
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "health_index.settings_saved",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: data,
    });
  });
}

/**
 * The last two saved scores, for the overview card: cheap to read on every
 * visit, unlike working the index out. Null for anyone who may not see it.
 */
export async function latestHealthScores(ctx: TenantContext) {
  if (!canSeeHealthIndex(ctx)) return null;
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.healthIndexSnapshot.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { day: "desc" },
      take: 2,
      select: { day: true, overall: true, evidence: true, alerts: true },
    }),
  );
  const [latest, previous] = rows.map((r) => ({ ...r, overall: r.overall?.toNumber() ?? null }));
  return {
    latest: latest ?? null,
    change:
      latest?.overall != null && previous?.overall != null
        ? Math.round((latest.overall - previous.overall) * 10) / 10
        : null,
  };
}

// ─── Self-assessment (ADR-316) ───

/** The latest answer to each question, with its note and who gave it. */
async function latestAnswersWithNotes(organizationId: string) {
  const rows = await withTenantTx(organizationId, (tx) =>
    tx.healthSelfAnswer.findMany({
      where: { organizationId },
      orderBy: { answeredAt: "desc" },
      distinct: ["question"],
    }),
  );
  return rows.filter((r): r is typeof r & { question: QuestionKey } =>
    (QUESTION_KEYS as readonly string[]).includes(r.question),
  );
}

async function latestAnswers(organizationId: string): Promise<Answer[]> {
  return (await latestAnswersWithNotes(organizationId)).map((r) => ({
    question: r.question,
    level: r.level,
    answeredAt: r.answeredAt,
  }));
}

/** Answers still valid and not "does not apply", for the priority actions. */
function currentPractices(answers: readonly Answer[], now = new Date()) {
  const cutoff = now.getTime() - ANSWER_VALID_DAYS * 86_400_000;
  return answers
    .filter((a) => a.level !== null && a.answeredAt.getTime() >= cutoff)
    .map((a) => ({ question: a.question, level: a.level! }));
}

/** The questionnaire with each question's latest answer. */
export async function selfAssessment(ctx: TenantContext) {
  if (!canSeeHealthIndex(ctx)) throw forbidden();
  const latest = await latestAnswersWithNotes(ctx.organizationId);
  const cutoff = Date.now() - ANSWER_VALID_DAYS * 86_400_000;
  const users = await withTenantTx(ctx.organizationId, (tx) =>
    tx.user.findMany({
      where: { id: { in: [...new Set(latest.map((a) => a.answeredByUserId))] } },
      select: { id: true, name: true },
    }),
  );
  return QUESTION_KEYS.map((q) => {
    const a = latest.find((x) => x.question === q);
    return {
      question: q,
      level: a ? a.level : undefined,
      note: a?.note ?? "",
      answeredAt: a?.answeredAt ?? null,
      answeredBy: a ? (users.find((u) => u.id === a.answeredByUserId)?.name ?? null) : null,
      expired: a ? a.answeredAt.getTime() < cutoff : false,
    };
  });
}

/** Days after which saving an unchanged answer records it again, confirming it. */
const RECONFIRM_DAYS = 30;

/**
 * Save the answers given. An answer is added when it differs from the latest
 * or confirms one older than 30 days; earlier answers stay as they were.
 */
export async function saveSelfAssessment(
  ctx: TenantContext,
  raw: Record<string, unknown>,
  notes: Record<string, string>,
) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = answersSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const latest = await latestAnswersWithNotes(ctx.organizationId);
  const reconfirm = Date.now() - RECONFIRM_DAYS * 86_400_000;
  const rows = QUESTION_KEYS.flatMap((q) => {
    const v = parsed.data[q];
    if (v === undefined || v === "") return [];
    const level = v === "NA" ? null : Number(v);
    const note = (notes[q] ?? "").trim().slice(0, 1000) || null;
    const prev = latest.find((a) => a.question === q);
    const same = prev && prev.level === level && (prev.note ?? null) === note;
    if (same && prev.answeredAt.getTime() >= reconfirm) return [];
    return [
      {
        organizationId: ctx.organizationId,
        question: q,
        level,
        note,
        questionsVersion: QUESTIONS_VERSION,
        answeredByUserId: ctx.userId,
      },
    ];
  });
  if (rows.length === 0) return { saved: 0 };
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.healthSelfAnswer.createMany({ data: rows });
    await recordAudit(tx, actorOf(ctx), {
      action: "health_index.self_assessed",
      entityType: "organization",
      entityId: ctx.organizationId,
      changes: { answers: rows.length, questions: rows.map((r) => r.question) },
    });
  });
  return { saved: rows.length };
}
