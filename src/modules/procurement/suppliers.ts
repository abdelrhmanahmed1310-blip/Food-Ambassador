import "server-only";
import { currencyConverter } from "@/modules/fx/service";
import { EXPIRY_WARNING_DAYS } from "@/modules/hr/rules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { assertDocumentCurrency } from "@/modules/fx/service";
import type { Prisma } from "@/generated/prisma/client";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, diff, recordAudit } from "@/modules/audit/service";
import { findProduct, quantityInBaseUnit } from "@/modules/catalog/service";
import { runIdempotent } from "@/modules/shared/idempotency";
import type { ListStatus } from "@/modules/sites/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { isUniqueViolation } from "@/server/db/errors";
import { inSequence, withTenantTx, type Tx } from "@/server/db/transactions";
import { businessRuleViolation, conflict, notFound, validationFailed } from "@/server/errors";
import { initialSupplierStatus, notifySupplierWaiting } from "./compliance";
import { supplierPerformance } from "./rules";
import { createSupplierSchema, supplierProductSchema, supplierSchema } from "./schemas";

export const SUPPLIER_PAGE_SIZE = 25;

const dec = (v: { toString(): string }) => new Decimal(v.toString());

function codeConflict(error: unknown): never {
  if (isUniqueViolation(error, "suppliers_organization_id_code_key"))
    throw conflict("A supplier with this code already exists", {
      field: "code",
      reason: "codeTaken",
    });
  throw error;
}

/** Stored as null when it is the base currency (ADR-050). */
function supplierCurrency(ctx: TenantContext, currency: string | undefined) {
  if (!currency || currency === ctx.baseCurrency) return null;
  assertDocumentCurrency(ctx, currency);
  return currency;
}

export async function loadSupplier(tx: Tx, ctx: TenantContext, supplierId: string) {
  const supplier = await tx.supplier.findFirst({
    where: { organizationId: ctx.organizationId, id: supplierId },
  });
  if (!supplier) throw notFound("Supplier");
  return supplier;
}

export async function listSuppliers(
  ctx: TenantContext,
  options: {
    q?: string;
    status?: ListStatus;
    page?: number;
    /** Approval state (ADR-091). */
    approval?: "PENDING_APPROVAL" | "APPROVED" | "BLOCKED";
    /** Suppliers with a document already expired, or expiring within 30 days. */
    documents?: "expired" | "expiring";
  } = {},
) {
  assertPermission(ctx.grants, "suppliers.view");
  const page = Math.max(1, options.page ?? 1);
  const q = options.q?.trim();
  const status = options.status ?? "active";
  const today = businessDate(ctx.timeZone);
  const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
  const where: Prisma.SupplierWhereInput = {
    organizationId: ctx.organizationId,
    ...(options.approval ? { status: options.approval } : {}),
    ...(options.documents
      ? {
          documents: {
            some: {
              archivedAt: null,
              expiresOn:
                options.documents === "expired"
                  ? { lt: asDate(today) }
                  : { gte: asDate(today), lte: asDate(addDays(today, EXPIRY_WARNING_DAYS)) },
            },
          },
        }
      : {}),
    ...(status === "active"
      ? { archivedAt: null }
      : status === "archived"
        ? { archivedAt: { not: null } }
        : {}),
    ...(q
      ? {
          OR: [
            { code: { contains: q, mode: "insensitive" } },
            { name: { contains: q, mode: "insensitive" } },
            { nameAr: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  return withTenantTx(ctx.organizationId, async (tx) => {
    const [total, items] = await inSequence([
      tx.supplier.count({ where }),
      tx.supplier.findMany({
        where,
        orderBy: { code: "asc" },
        skip: (page - 1) * SUPPLIER_PAGE_SIZE,
        take: SUPPLIER_PAGE_SIZE,
        include: { _count: { select: { products: { where: { archivedAt: null } } } } },
      }),
    ]);
    return {
      items,
      total,
      page,
      pageCount: Math.max(1, Math.ceil(total / SUPPLIER_PAGE_SIZE)),
    };
  });
}

/** Active suppliers for pickers. */
export async function supplierOptions(ctx: TenantContext) {
  assertPermission(ctx.grants, "suppliers.view");
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.supplier.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, code: true, name: true, nameAr: true, currency: true, status: true },
      orderBy: { code: "asc" },
      take: 2000,
    }),
  );
}

export async function createSupplier(ctx: TenantContext, rawInput: unknown) {
  assertPermission(ctx.grants, "suppliers.manage");
  const parsed = createSupplierSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { idempotencyKey, ...raw } = parsed.data;
  const input = { ...raw, currency: supplierCurrency(ctx, raw.currency) };
  try {
    return await runIdempotent(
      ctx,
      { key: idempotencyKey, operation: "supplier.create", input },
      async (tx) => {
        // Waits for a second person's approval when the organization asks for it (ADR-091).
        const status = await initialSupplierStatus(tx, ctx);
        const supplier = await tx.supplier.create({
          data: {
            ...input,
            organizationId: ctx.organizationId,
            status,
            createdByUserId: ctx.userId,
          },
          select: { id: true, code: true },
        });
        await recordAudit(tx, actorOf(ctx), {
          action: "supplier.created",
          entityType: "supplier",
          entityId: supplier.id,
          changes: { ...input, status },
        });
        if (status === "PENDING_APPROVAL") await notifySupplierWaiting(tx, ctx, supplier);
        return { id: supplier.id };
      },
    );
  } catch (error) {
    codeConflict(error);
  }
}

export async function updateSupplier(ctx: TenantContext, supplierId: string, rawInput: unknown) {
  assertPermission(ctx.grants, "suppliers.manage");
  const parsed = supplierSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const d = parsed.data;
  // Cleared optional fields are stored as null.
  const input = {
    code: d.code,
    name: d.name,
    nameAr: d.nameAr ?? null,
    taxId: d.taxId ?? null,
    contactName: d.contactName ?? null,
    email: d.email ?? null,
    phone: d.phone ?? null,
    address: d.address ?? null,
    paymentTermsDays: d.paymentTermsDays ?? null,
    leadTimeDays: d.leadTimeDays ?? null,
    currency: supplierCurrency(ctx, d.currency),
    note: d.note ?? null,
  };
  try {
    await withTenantTx(ctx.organizationId, async (tx) => {
      const before = await loadSupplier(tx, ctx, supplierId);
      await tx.supplier.update({ where: { id: before.id }, data: input });
      // Last prices are in the supplier's currency; after a change they are no longer comparable.
      if ((before.currency ?? null) !== input.currency)
        await tx.supplierProduct.updateMany({
          where: { organizationId: ctx.organizationId, supplierId: before.id },
          data: { lastUnitPrice: null, lastPriceAt: null },
        });
      const changes = diff(before as unknown as Record<string, unknown>, input);
      if (Object.keys(changes).length > 0)
        await recordAudit(tx, actorOf(ctx), {
          action: "supplier.updated",
          entityType: "supplier",
          entityId: before.id,
          changes,
        });
    });
  } catch (error) {
    codeConflict(error);
  }
}

/**
 * Set a supplier's lead time from what its deliveries took (ADR-291): only
 * that field, for whoever manages suppliers; reorder planning orders that
 * many days ahead. Items with their own lead time keep it.
 */
export async function setSupplierLeadTime(ctx: TenantContext, supplierId: string, days: number) {
  assertPermission(ctx.grants, "suppliers.manage");
  if (!Number.isInteger(days) || days < 0 || days > 3650)
    throw businessRuleViolation("INVALID_LEAD_TIME", "Lead time must be 0 to 3650 days", {
      field: "leadTimeDays",
    });
  await withTenantTx(ctx.organizationId, async (tx) => {
    const before = await loadSupplier(tx, ctx, supplierId);
    if (before.leadTimeDays === days) return;
    await tx.supplier.update({ where: { id: before.id }, data: { leadTimeDays: days } });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.updated",
      entityType: "supplier",
      entityId: before.id,
      changes: { leadTimeDays: { from: before.leadTimeDays, to: days } },
    });
  });
}

export async function setSupplierArchived(
  ctx: TenantContext,
  supplierId: string,
  archived: boolean,
) {
  assertPermission(ctx.grants, "suppliers.manage");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const supplier = await loadSupplier(tx, ctx, supplierId);
    if (archived) {
      const open = await tx.purchaseOrder.count({
        where: {
          organizationId: ctx.organizationId,
          supplierId: supplier.id,
          status: { in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PARTIALLY_RECEIVED"] },
        },
      });
      if (open > 0)
        throw businessRuleViolation(
          "SUPPLIER_HAS_OPEN_ORDERS",
          "Close or cancel this supplier's open orders first",
        );
    }
    await tx.supplier.update({
      where: { id: supplier.id },
      data: { archivedAt: archived ? new Date() : null },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: archived ? "supplier.archived" : "supplier.restored",
      entityType: "supplier",
      entityId: supplier.id,
    });
  });
}

// ─── Supplier products ───

/** Add or update what this supplier sells a product as (unit, SKU, price, lead time). */
export async function saveSupplierProduct(
  ctx: TenantContext,
  supplierId: string,
  rawInput: unknown,
) {
  assertPermission(ctx.grants, "suppliers.manage");
  assertPermission(ctx.grants, "catalog.view");
  const parsed = supplierProductSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const input = parsed.data;
  return withTenantTx(ctx.organizationId, async (tx) => {
    const supplier = await loadSupplier(tx, ctx, supplierId);
    const product = await findProduct(tx, ctx, input.productId);
    // The purchase unit must convert to the product's base unit.
    await quantityInBaseUnit(tx, ctx, product, input.purchaseUomId, "1");
    const data = {
      purchaseUomId: input.purchaseUomId,
      supplierSku: input.supplierSku ?? null,
      lastUnitPrice: input.lastUnitPrice ?? null,
      leadTimeDays: input.leadTimeDays ?? null,
      minOrderQuantity: input.minOrderQuantity ?? null,
      preferred: input.preferred,
      archivedAt: null,
    };
    const row = await tx.supplierProduct.upsert({
      where: {
        organizationId_supplierId_productId: {
          organizationId: ctx.organizationId,
          supplierId: supplier.id,
          productId: product.id,
        },
      },
      create: {
        ...data,
        organizationId: ctx.organizationId,
        supplierId: supplier.id,
        productId: product.id,
        lastPriceAt: input.lastUnitPrice ? new Date() : null,
      },
      update: data,
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.product_saved",
      entityType: "supplier",
      entityId: supplier.id,
      changes: input,
    });
    return row;
  });
}

export async function removeSupplierProduct(
  ctx: TenantContext,
  supplierId: string,
  supplierProductId: string,
) {
  assertPermission(ctx.grants, "suppliers.manage");
  await withTenantTx(ctx.organizationId, async (tx) => {
    const row = await tx.supplierProduct.findFirst({
      where: { organizationId: ctx.organizationId, supplierId, id: supplierProductId },
    });
    if (!row) throw notFound("Supplier product");
    // Kept (archived) so price history and order defaults stay explainable.
    await tx.supplierProduct.update({ where: { id: row.id }, data: { archivedAt: new Date() } });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.product_removed",
      entityType: "supplier",
      entityId: supplierId,
      changes: { productId: row.productId },
    });
  });
}

/** Supplier page: details, products, recent orders and the scorecard. */
export async function getSupplier(ctx: TenantContext, supplierId: string) {
  assertPermission(ctx.grants, "suppliers.view");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const supplier = await loadSupplier(tx, ctx, supplierId);
    const [products, receipts, finished, priceHistory] = await inSequence([
      tx.supplierProduct.findMany({
        where: { organizationId: ctx.organizationId, supplierId: supplier.id, archivedAt: null },
        include: {
          product: {
            select: {
              id: true,
              sku: true,
              nameEn: true,
              nameAr: true,
              baseUom: { select: { code: true } },
            },
          },
          purchaseUom: { select: { id: true, code: true } },
        },
        orderBy: { product: { sku: "asc" } },
      }),
      tx.goodsReceipt.findMany({
        where: { organizationId: ctx.organizationId, supplierId: supplier.id, status: "POSTED" },
        select: {
          receivedAt: true,
          exchangeRate: true,
          company: { select: { currency: true } },
          purchaseOrder: { select: { expectedOn: true } },
          warehouse: { select: { branch: { select: { timeZone: true } } } },
          lines: {
            select: {
              acceptedQuantity: true,
              rejectedQuantity: true,
              acceptedQuantityBase: true,
              rejectedQuantityBase: true,
              unitPrice: true,
              orderedUnitPrice: true,
            },
          },
        },
      }),
      tx.purchaseOrderLine.findMany({
        where: {
          organizationId: ctx.organizationId,
          purchaseOrder: { supplierId: supplier.id, status: { in: ["RECEIVED", "CLOSED"] } },
        },
        select: { purchaseOrderId: true, quantityBase: true, receivedQuantityBase: true },
      }),
      // Prices actually charged, newest first (posted receipts only).
      tx.goodsReceiptLine.findMany({
        where: {
          organizationId: ctx.organizationId,
          acceptedQuantity: { gt: 0 },
          receipt: { supplierId: supplier.id, status: "POSTED" },
        },
        select: {
          id: true,
          unitPrice: true,
          orderedUnitPrice: true,
          acceptedQuantity: true,
          uom: { select: { code: true } },
          product: { select: { id: true, sku: true, nameEn: true, nameAr: true } },
          receipt: { select: { id: true, number: true, receivedAt: true, currency: true } },
        },
        orderBy: { receipt: { receivedAt: "desc" } },
        take: 50,
      }),
    ]);
    const byOrder = new Map<string, { orderedBase: Decimal; acceptedBase: Decimal }>();
    for (const l of finished) {
      const o = byOrder.get(l.purchaseOrderId) ?? {
        orderedBase: new Decimal(0),
        acceptedBase: new Decimal(0),
      };
      o.orderedBase = o.orderedBase.plus(dec(l.quantityBase));
      o.acceptedBase = o.acceptedBase.plus(dec(l.receivedQuantityBase));
      byOrder.set(l.purchaseOrderId, o);
    }
    const dateIn = (d: Date, tz: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
    // Price variance in the group currency: each receipt at its own rate into its
    // company's currency, then converted at today's rate (ADR-050/086); a receipt
    // whose currency has no usable rate is left out.
    const conv = await currencyConverter(tx, ctx, { date: businessDate(ctx.timeZone) });
    const variances: Decimal[] = [];
    for (const r of receipts) {
      const inCompany = r.lines
        .reduce(
          (a, l) =>
            a.plus(dec(l.unitPrice).minus(dec(l.orderedUnitPrice)).times(dec(l.acceptedQuantity))),
          new Decimal(0),
        )
        .times(dec(r.exchangeRate));
      variances.push(
        (await conv.convert(inCompany, r.company?.currency ?? ctx.groupCurrency)) ?? new Decimal(0),
      );
    }
    const performance = supplierPerformance({
      receipts: receipts.map((r, index) => {
        const tz = r.warehouse.branch.timeZone ?? ctx.timeZone;
        return {
          receivedOn: dateIn(r.receivedAt, tz),
          expectedOn: r.purchaseOrder.expectedOn?.toISOString().slice(0, 10) ?? null,
          receivedBase: r.lines.reduce(
            (a, l) => a.plus(dec(l.acceptedQuantityBase)).plus(dec(l.rejectedQuantityBase)),
            new Decimal(0),
          ),
          acceptedBase: r.lines.reduce(
            (a, l) => a.plus(dec(l.acceptedQuantityBase)),
            new Decimal(0),
          ),
          rejectedBase: r.lines.reduce(
            (a, l) => a.plus(dec(l.rejectedQuantityBase)),
            new Decimal(0),
          ),
          priceVariance: variances[index],
        };
      }),
      finishedOrders: [...byOrder.values()],
    });
    return { supplier, products, performance, priceHistory };
  });
}

/**
 * Make one supplier the preferred source of a product, and the others not
 * (ADR-181): reorder planning then orders from it. The supplier must already
 * supply the product, be approved and not archived.
 */
export async function setPreferredSupplier(
  ctx: TenantContext,
  productId: string,
  supplierId: string,
) {
  assertPermission(ctx.grants, "suppliers.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const row = await tx.supplierProduct.findFirst({
      where: { organizationId: ctx.organizationId, productId, supplierId, archivedAt: null },
      include: { supplier: { select: { status: true, archivedAt: true, code: true } } },
    });
    if (!row) throw notFound("Supplier product");
    if (row.supplier.archivedAt || row.supplier.status !== "APPROVED")
      throw businessRuleViolation(
        "SUPPLIER_NOT_APPROVED",
        "Only an approved supplier can be preferred",
      );
    const before = await tx.supplierProduct.findMany({
      where: { organizationId: ctx.organizationId, productId, preferred: true },
      select: { supplierId: true },
    });
    await tx.supplierProduct.updateMany({
      where: {
        organizationId: ctx.organizationId,
        productId,
        preferred: true,
        NOT: { id: row.id },
      },
      data: { preferred: false },
    });
    await tx.supplierProduct.update({ where: { id: row.id }, data: { preferred: true } });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.preferred_set",
      entityType: "supplier",
      entityId: supplierId,
      changes: { productId, previous: before.map((b) => b.supplierId) },
    });
    return { productId, supplierId };
  });
}
