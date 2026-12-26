import "server-only";
import { accessibleScope, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { nextDocumentNumber } from "@/modules/inventory/posting";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { judgeResult, resultsSchema, sampleOverdue, sampleSchema, sentSchema } from "./lab-rules";
import { noteSchema } from "./schemas";
import { loadBranch, openNonConformanceInTx } from "./service";

/**
 * Laboratory samples and results (DECISIONS.md ADR-309): a sample is planned
 * at a branch, sent to a laboratory, and its results are entered as the
 * laboratory reported them. A result out of specification opens one
 * non-conformance for the sample. The system never invents a result or a
 * limit; it compares only the numbers and limits people enter.
 */

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

async function log(
  tx: Tx,
  ctx: TenantContext,
  s: { id: string; number: string },
  action: string,
  changes: object = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `lab_sample.${action}`,
    entityType: "lab_sample",
    entityId: s.id,
    changes: { number: s.number, ...changes },
  });
}

export async function planSample(ctx: TenantContext, rawInput: unknown) {
  const parsed = sampleSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const branch = await loadBranch(tx, ctx, v.branchId, "foodsafety.record");
    if (
      v.productId &&
      !(await tx.product.count({ where: { organizationId: ctx.organizationId, id: v.productId } }))
    )
      throw notFound("Product");
    const number = await nextDocumentNumber(
      tx,
      ctx.organizationId,
      "LAB",
      Number(v.plannedOn.slice(0, 4)),
    );
    const s = await tx.labSample.create({
      data: {
        organizationId: ctx.organizationId,
        number,
        branchId: branch.id,
        sampleType: v.sampleType,
        productId: v.productId ?? null,
        lotCode: v.lotCode ?? null,
        description: v.description,
        laboratory: v.laboratory,
        plannedOn: asDate(v.plannedOn),
        createdByUserId: ctx.userId,
      },
      select: { id: true, number: true },
    });
    await log(tx, ctx, s, "planned", v);
    return s;
  });
}

async function lockSample(tx: Tx, ctx: TenantContext, id: string) {
  await tx.$queryRaw`SELECT 1 FROM "lab_samples" WHERE "organization_id" = ${ctx.organizationId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
  const s = await tx.labSample.findFirst({ where: { organizationId: ctx.organizationId, id } });
  if (!s || !hasPermission(ctx.grants, "foodsafety.view", { branchId: s.branchId }))
    throw notFound("Lab sample");
  const branch = await loadBranch(tx, ctx, s.branchId, "foodsafety.record");
  return { ...s, branch };
}

const wrongStatus = () =>
  businessRuleViolation("LAB_SAMPLE_STATUS", "The sample is not at a step where this can be done");

export async function markSampleSent(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = sentSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockSample(tx, ctx, id);
    if (s.status !== "PLANNED") throw wrongStatus();
    if (parsed.data.sentOn > businessDate(s.branch.timeZone ?? ctx.timeZone))
      throw businessRuleViolation("LAB_SENT_IN_FUTURE", "The sample cannot be sent in the future", {
        field: "sentOn",
      });
    await tx.labSample.update({
      where: { id: s.id },
      data: {
        status: "SENT",
        sentOn: asDate(parsed.data.sentOn),
        labReference: parsed.data.labReference ?? s.labReference,
      },
    });
    await log(tx, ctx, s, "sent", parsed.data);
  });
}

/**
 * The laboratory's results, as reported. Any result out of specification
 * opens one HIGH non-conformance for the sample, listing what failed.
 */
export async function recordSampleResults(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = resultsSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockSample(tx, ctx, id);
    if (s.status !== "SENT") throw wrongStatus();
    const judged = parsed.data.results.map((r) => ({ r, j: judgeResult(r) }));
    for (const { r, j } of judged)
      await tx.labResult.create({
        data: {
          organizationId: ctx.organizationId,
          sampleId: s.id,
          parameter: r.parameter,
          resultText: r.resultText,
          value: r.value ?? null,
          unit: r.unit ?? null,
          nutrient: r.nutrient ?? null,
          specMin: r.specMin ?? null,
          specMax: r.specMax ?? null,
          outcome: j.outcome,
          outcomeSource: j.source,
          createdByUserId: ctx.userId,
        },
      });
    const failed = judged.filter((x) => x.j.outcome === "FAIL");
    const nc = failed.length
      ? await openNonConformanceInTx(tx, ctx, {
          branchId: s.branchId,
          timeZone: s.branch.timeZone,
          title: `Lab ${s.number} — out of specification`,
          description: [
            `${s.description} (${s.laboratory}${s.labReference ? `, ${s.labReference}` : ""})`,
            ...failed.map(
              ({ r }) =>
                `${r.parameter}: ${r.resultText}${r.unit ? ` ${r.unit}` : ""}${
                  r.specMin || r.specMax ? ` (limit ${r.specMin ?? ""}–${r.specMax ?? ""})` : ""
                }`,
            ),
          ].join("\n"),
          severity: "HIGH",
          source: "LAB",
        })
      : null;
    await tx.labSample.update({
      where: { id: s.id },
      data: {
        status: "RESULTED",
        resultedAt: new Date(),
        resultedByUserId: ctx.userId,
        nonConformanceId: nc?.id ?? null,
      },
    });
    await log(tx, ctx, s, "resulted", {
      results: judged.length,
      failed: failed.map((x) => x.r.parameter),
      nonConformance: nc?.number ?? null,
    });
    return { failed: failed.length, nonConformance: nc };
  });
}

export async function cancelSample(ctx: TenantContext, id: string, rawInput: unknown) {
  const parsed = noteSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await lockSample(tx, ctx, id);
    if (s.status !== "PLANNED" && s.status !== "SENT") throw wrongStatus();
    await tx.labSample.update({
      where: { id: s.id },
      data: { status: "CANCELLED", cancelReason: parsed.data.note },
    });
    await log(tx, ctx, s, "cancelled", { reason: parsed.data.note });
  });
}

function scope(ctx: TenantContext) {
  const s = accessibleScope(ctx.grants, "foodsafety.view");
  return s.all ? {} : { branchId: { in: s.branchIds } };
}

export async function listSamples(ctx: TenantContext, filters: { open?: boolean } = {}) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) throw forbidden();
  const today = businessDate(ctx.timeZone);
  return withTenantTx(ctx.organizationId, async (tx) =>
    (
      await tx.labSample.findMany({
        where: {
          organizationId: ctx.organizationId,
          ...scope(ctx),
          ...(filters.open ? { status: { in: ["PLANNED", "SENT"] } } : {}),
        },
        include: {
          branch: { select: { code: true } },
          product: { select: { sku: true, nameEn: true } },
          results: { select: { outcome: true } },
        },
        orderBy: { plannedOn: "desc" },
        take: 200,
      })
    ).map((s) => ({
      ...s,
      overdue: sampleOverdue(s.status, day(s.plannedOn), today),
      failed: s.results.filter((r) => r.outcome === "FAIL").length,
    })),
  );
}

export async function getSample(ctx: TenantContext, id: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await tx.labSample.findFirst({
      where: { organizationId: ctx.organizationId, id },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, nameEn: true } },
        results: { orderBy: { createdAt: "asc" } },
        nonConformance: { select: { id: true, number: true, status: true } },
      },
    });
    if (!s || !hasPermission(ctx.grants, "foodsafety.view", { branchId: s.branchId }))
      throw notFound("Lab sample");
    const record = hasPermission(ctx.grants, "foodsafety.record", { branchId: s.branchId });
    return {
      sample: s,
      overdue: sampleOverdue(s.status, day(s.plannedOn), businessDate(ctx.timeZone)),
      can: {
        send: record && s.status === "PLANNED",
        result: record && s.status === "SENT",
        cancel: record && (s.status === "PLANNED" || s.status === "SENT"),
      },
    };
  });
}

/** Samples resulted in the last days with a result out of specification (Control Tower). */
export async function labOutOfSpec(ctx: TenantContext, days = 90) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) throw forbidden();
  const since = new Date(Date.now() - days * 86_400_000);
  return withTenantTx(ctx.organizationId, async (tx) => {
    const where = {
      organizationId: ctx.organizationId,
      ...scope(ctx),
      status: "RESULTED",
      resultedAt: { gte: since },
    };
    const [resulted, failed] = await Promise.all([
      tx.labSample.count({ where }),
      tx.labSample.count({ where: { ...where, results: { some: { outcome: "FAIL" } } } }),
    ]);
    return { resulted, failed };
  });
}
