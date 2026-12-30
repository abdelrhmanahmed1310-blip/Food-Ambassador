import "server-only";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { uuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { approvalSchema, parameterSchema, specSchema } from "./programs-rules";

/**
 * Product specifications (DECISIONS.md ADR-318): versioned, written by one
 * person and approved by another. Only a draft can change; approving
 * supersedes the product's previous approved version.
 */

export const canSeeSpecifications = (ctx: TenantContext) =>
  holdsAnyGrant(ctx.grants, "foodsafety.view");
const canManage = (ctx: TenantContext) => hasPermission(ctx.grants, "foodsafety.manage");

async function log(
  tx: Tx,
  ctx: TenantContext,
  id: string,
  action: string,
  changes: Record<string, unknown> = {},
) {
  await recordAudit(tx, actorOf(ctx), {
    action: `specification.${action}`,
    entityType: "product_specification",
    entityId: id,
    changes,
  });
}

/** Products with their latest specification, approved first. */
export async function listSpecifications(ctx: TenantContext) {
  if (!canSeeSpecifications(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const specs = await tx.productSpecification.findMany({
      where: { organizationId: ctx.organizationId, status: { in: ["DRAFT", "APPROVED"] } },
      include: {
        product: { select: { id: true, sku: true, nameEn: true } },
        _count: { select: { parameters: true } },
      },
      orderBy: [{ product: { sku: "asc" } }, { version: "desc" }],
    });
    return specs.map((s) => ({
      id: s.id,
      product: s.product,
      version: s.version,
      status: s.status,
      shelfLifeDays: s.shelfLifeDays,
      shelfLifeBasis: s.shelfLifeBasis,
      parameters: s._count.parameters,
      approvedAt: s.approvedAt,
    }));
  });
}

/** Products that have no specification yet, to start one. */
export async function productsWithoutSpecification(ctx: TenantContext) {
  if (!canManage(ctx)) return [];
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.product.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null, specifications: { none: {} } },
      select: { id: true, sku: true, nameEn: true },
      orderBy: { sku: "asc" },
      take: 500,
    }),
  );
}

async function loadSpec(tx: Tx, ctx: TenantContext, id: string) {
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) throw notFound("Specification");
  const s = await tx.productSpecification.findFirst({
    where: { organizationId: ctx.organizationId, id: parsed.data },
  });
  if (!s) throw notFound("Specification");
  return s;
}

function assertDraft(s: { status: string }) {
  if (s.status !== "DRAFT")
    throw businessRuleViolation("SPEC_NOT_DRAFT", "Only a draft can change; start a new version");
}

/** Start the first specification of a product. */
export async function createSpecification(ctx: TenantContext, productId: string, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = specSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const pid = uuidSchema.safeParse(productId);
  if (!pid.success) throw notFound("Product");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const product = await tx.product.findFirst({
      where: { organizationId: ctx.organizationId, id: pid.data, archivedAt: null },
      select: { id: true },
    });
    if (!product) throw notFound("Product");
    const last = await tx.productSpecification.findFirst({
      where: { organizationId: ctx.organizationId, productId: product.id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    if (last)
      throw businessRuleViolation(
        "SPEC_EXISTS",
        "The product has a specification; start a new version of it",
      );
    const s = await tx.productSpecification.create({
      data: {
        organizationId: ctx.organizationId,
        productId: product.id,
        version: 1,
        ...parsed.data,
        createdByUserId: ctx.userId,
      },
    });
    await log(tx, ctx, s.id, "created", { version: 1 });
    return { id: s.id };
  });
}

export async function updateSpecification(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = specSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    assertDraft(s);
    // Whoever changes a draft wrote it, and may not approve it.
    await tx.productSpecification.update({
      where: { id: s.id },
      data: { ...parsed.data, createdByUserId: ctx.userId },
    });
    await log(tx, ctx, s.id, "updated");
  });
}

export async function addParameter(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = parameterSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    assertDraft(s);
    const count = await tx.specParameter.count({
      where: { organizationId: ctx.organizationId, specificationId: s.id },
    });
    await tx.specParameter.create({
      data: {
        organizationId: ctx.organizationId,
        specificationId: s.id,
        ...parsed.data,
        sortOrder: count,
      },
    });
    await tx.productSpecification.update({
      where: { id: s.id },
      data: { createdByUserId: ctx.userId },
    });
    await log(tx, ctx, s.id, "parameter_added", {
      name: parsed.data.name,
      category: parsed.data.category,
    });
  });
}

export async function removeParameter(ctx: TenantContext, id: string, parameterId: string) {
  assertPermission(ctx.grants, "foodsafety.manage");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    assertDraft(s);
    const pid = uuidSchema.safeParse(parameterId);
    const p = pid.success
      ? await tx.specParameter.findFirst({
          where: { organizationId: ctx.organizationId, specificationId: s.id, id: pid.data },
        })
      : null;
    if (!p) throw notFound("Parameter");
    await tx.specParameter.delete({ where: { id: p.id } });
    await tx.productSpecification.update({
      where: { id: s.id },
      data: { createdByUserId: ctx.userId },
    });
    await log(tx, ctx, s.id, "parameter_removed", { name: p.name });
  });
}

/** Someone other than its writer approves it; the previous approved version is superseded. */
export async function approveSpecification(ctx: TenantContext, id: string, raw: unknown) {
  assertPermission(ctx.grants, "foodsafety.manage");
  const parsed = approvalSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  await withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    assertDraft(s);
    if (s.createdByUserId === ctx.userId)
      throw businessRuleViolation(
        "SPEC_SELF_APPROVAL",
        "Someone other than who wrote it must approve it",
      );
    const params = await tx.specParameter.count({
      where: { organizationId: ctx.organizationId, specificationId: s.id },
    });
    if (params === 0)
      throw businessRuleViolation(
        "SPEC_NO_PARAMETERS",
        "Add at least one tested parameter before approving",
      );
    const now = new Date();
    await tx.productSpecification.updateMany({
      where: { organizationId: ctx.organizationId, productId: s.productId, status: "APPROVED" },
      data: { status: "SUPERSEDED", supersededAt: now },
    });
    await tx.productSpecification.update({
      where: { id: s.id },
      data: {
        status: "APPROVED",
        approvedByUserId: ctx.userId,
        approvedAt: now,
        approvalNote: parsed.data.note,
      },
    });
    await log(tx, ctx, s.id, "approved", { version: s.version });
  });
}

/** A new draft copied from the latest version, to change an approved specification. */
export async function newSpecificationVersion(ctx: TenantContext, id: string) {
  assertPermission(ctx.grants, "foodsafety.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    const latest = await tx.productSpecification.findFirst({
      where: { organizationId: ctx.organizationId, productId: s.productId },
      orderBy: { version: "desc" },
      include: { parameters: { orderBy: { sortOrder: "asc" } } },
    });
    if (!latest || latest.status === "DRAFT")
      throw businessRuleViolation("SPEC_DRAFT_EXISTS", "A draft version is already open");
    const next = await tx.productSpecification.create({
      data: {
        organizationId: ctx.organizationId,
        productId: s.productId,
        version: latest.version + 1,
        description: latest.description,
        storage: latest.storage,
        packaging: latest.packaging,
        allergenStatement: latest.allergenStatement,
        shelfLifeDays: latest.shelfLifeDays,
        shelfLifeBasis: latest.shelfLifeBasis,
        shelfLifeEvidence: latest.shelfLifeEvidence,
        createdByUserId: ctx.userId,
      },
    });
    if (latest.parameters.length)
      await tx.specParameter.createMany({
        data: latest.parameters.map((p) => ({
          specificationId: next.id,
          organizationId: ctx.organizationId,
          category: p.category,
          name: p.name,
          unit: p.unit,
          minValue: p.minValue,
          maxValue: p.maxValue,
          target: p.target,
          method: p.method,
          sortOrder: p.sortOrder,
        })),
      });
    await log(tx, ctx, next.id, "version_started", { version: next.version });
    return { id: next.id };
  });
}

export async function getSpecification(ctx: TenantContext, id: string) {
  if (!canSeeSpecifications(ctx)) throw forbidden();
  return withTenantTx(ctx.organizationId, async (tx) => {
    const s = await loadSpec(tx, ctx, id);
    const [product, parameters, versions, users] = await Promise.all([
      tx.product.findFirstOrThrow({
        where: { organizationId: ctx.organizationId, id: s.productId },
        select: { id: true, sku: true, nameEn: true, shelfLifeDays: true },
      }),
      tx.specParameter.findMany({
        where: { organizationId: ctx.organizationId, specificationId: s.id },
        orderBy: { sortOrder: "asc" },
      }),
      tx.productSpecification.findMany({
        where: { organizationId: ctx.organizationId, productId: s.productId },
        orderBy: { version: "desc" },
        select: { id: true, version: true, status: true, approvedAt: true },
      }),
      tx.user.findMany({
        where: {
          id: {
            in: [s.createdByUserId, s.approvedByUserId].filter((x): x is string => Boolean(x)),
          },
        },
        select: { id: true, name: true },
      }),
    ]);
    const name = (u: string | null) => (u ? (users.find((x) => x.id === u)?.name ?? null) : null);
    const manage = canManage(ctx);
    return {
      spec: s,
      product,
      parameters,
      versions,
      names: { writtenBy: name(s.createdByUserId), approvedBy: name(s.approvedByUserId) },
      can: {
        edit: manage && s.status === "DRAFT",
        approve: manage && s.status === "DRAFT" && s.createdByUserId !== ctx.userId,
        newVersion: manage && !versions.some((v) => v.status === "DRAFT"),
      },
    };
  });
}
