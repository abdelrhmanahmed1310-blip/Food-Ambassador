import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { Decimal } from "@/lib/decimal";
import { assertPermission, hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { storageFrom } from "@/modules/catalog/import-values";
import { findProduct, loadUnits, quantityInBaseUnit } from "@/modules/catalog/service";
import { EQUIPMENT_TYPES, equipmentSchema } from "@/modules/foodsafety/equipment";
import {
  fileTooLarge,
  missingColumns,
  parseImport,
  rowErrors,
  type ImportResult,
  type RowError,
} from "@/modules/inventory/csv";
import { initialSupplierStatus, notifySupplierWaiting } from "@/modules/procurement/compliance";
import { supplierSchema } from "@/modules/procurement/schemas";
import {
  LOCATION_ZONES,
  TEMPERATURE_ZONES,
  WAREHOUSE_TYPES,
  locationSchema,
  warehouseSchema,
} from "@/modules/sites/schemas";
import { assertDocumentCurrency } from "@/modules/fx/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx, type Tx } from "@/server/db/transactions";
import { AppError, forbidden } from "@/server/errors";

/**
 * Set-up lists by upload (DECISIONS.md ADR-280): suppliers, warehouses,
 * storage locations, equipment, and minimum and maximum stock levels — the
 * one-off lists a new organization keys in before go-live. Each row is
 * checked with its page's own schema and right (per branch or warehouse);
 * new records only, except stock levels, which set the level whether one
 * was there or not (as the reorder page does). All-or-nothing.
 */

export const MAX_SETUP_ROWS = 2000;

type Kind = "suppliers" | "warehouses" | "locations" | "equipment" | "levels";

export const SETUP_TEMPLATES: Record<Kind, string> = {
  suppliers: toCsv(
    [
      "code",
      "name",
      "name_ar",
      "vat_number",
      "contact_name",
      "email",
      "phone",
      "address",
      "payment_terms_days",
      "lead_time_days",
      "currency",
    ],
    [
      [
        "MILL",
        "Mill Co",
        "شركة المطاحن",
        "300000000000003",
        "Ahmed",
        "orders@mill.example",
        "+966112345678",
        "Industrial area, Riyadh",
        "30",
        "2",
        "",
      ],
    ],
  ),
  warehouses: toCsv(
    ["branch_code", "code", "name", "type"],
    [
      ["RYD", "MAIN", "Main store", "MAIN"],
      ["RYD", "KIT", "Kitchen store", "KITCHEN_STORE"],
    ],
  ),
  locations: toCsv(
    ["warehouse_code", "code", "name", "temperature_zone", "zone"],
    [
      ["MAIN", "DRY-A", "Dry store shelf A", "AMBIENT", "STORAGE"],
      ["MAIN", "CHILL-1", "Walk-in chiller", "CHILLED", "STORAGE"],
    ],
  ),
  equipment: toCsv(
    [
      "branch_code",
      "code",
      "name",
      "type",
      "serial_number",
      "location",
      "calibration_interval_days",
      "maintenance_interval_days",
    ],
    [["RYD", "FR-01", "Walk-in chiller", "FRIDGE", "SN-12345", "Back kitchen", "", "90"]],
  ),
  levels: toCsv(
    ["warehouse_code", "sku", "unit", "min_quantity", "max_quantity"],
    [["MAIN", "FLOUR", "kg", "50", "200"]],
  ),
};

class Rejected extends Error {
  constructor(readonly errors: RowError[]) {
    super("set-up import rejected");
  }
}

const cell = (r: Record<string, string>, name: string) => (r[name] ?? "").trim();

/** Schema issues as row errors, with a column name per field and the choices for an enum. */
function issuesOf(
  row: number,
  error: { issues: Array<{ path: PropertyKey[]; message: string }> },
  columns: Record<string, string>,
  choices: Record<string, { cell: string; allowed: readonly string[] }> = {},
): RowError[] {
  return error.issues.map((issue) => {
    const path = String(issue.path[0]);
    const choice = choices[path];
    if (choice)
      return {
        row,
        column: columns[path] ?? path,
        message: choice.cell ? "csvInvalidChoice" : "csvChoiceRequired",
        value: choice.cell,
        allowed: choice.allowed,
      };
    return { row, column: columns[path] ?? path, message: issue.message };
  });
}

/** Parse, check the size and columns, then run the rows in one transaction; any error rolls back. */
async function runImport(
  ctx: TenantContext,
  text: string,
  required: string[],
  run: (tx: Tx, records: Array<Record<string, string>>) => Promise<number>,
): Promise<ImportResult> {
  const parsed = parseImport(text);
  if (!parsed)
    return { ok: false, imported: 0, errors: [{ row: 0, column: "", message: "csvMalformed" }] };
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_SETUP_ROWS) return fileTooLarge(records.length);
  const missing = missingColumns(headers, required);
  if (missing) return missing;
  try {
    const imported = await withTenantTx(ctx.organizationId, (tx) => run(tx, records));
    return { ok: true, imported, errors: [] };
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, imported: 0, errors: error.errors };
    throw error;
  }
}

/** Codes already used, and repeats within the file. */
function duplicateCheck(errors: RowError[], taken: Set<string>) {
  const seen = new Set<string>();
  return (row: number, key: string, column = "code") => {
    if (taken.has(key)) errors.push({ row, column, message: "codeTaken" });
    else if (seen.has(key)) errors.push({ row, column, message: "codeDuplicateInFile" });
    seen.add(key);
  };
}

const finish = (errors: RowError[]) => {
  if (errors.length > 0) throw new Rejected(errors.sort((a, b) => a.row - b.row));
};

// ─── Suppliers ───

export async function importSuppliers(ctx: TenantContext, text: string) {
  assertPermission(ctx.grants, "suppliers.manage");
  return runImport(ctx, text, ["code", "name"], async (tx, records) => {
    const org = ctx.organizationId;
    const errors: RowError[] = [];
    const dup = duplicateCheck(
      errors,
      new Set(
        (
          await tx.supplier.findMany({ where: { organizationId: org }, select: { code: true } })
        ).map((s) => s.code.toUpperCase()),
      ),
    );
    const columns: Record<string, string> = {
      code: "code",
      name: "name",
      nameAr: "name_ar",
      taxId: "vat_number",
      contactName: "contact_name",
      email: "email",
      phone: "phone",
      address: "address",
      paymentTermsDays: "payment_terms_days",
      leadTimeDays: "lead_time_days",
      currency: "currency",
    };
    const rows: Array<Omit<Prisma.SupplierUncheckedCreateInput, "organizationId">> = [];
    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const v = supplierSchema.safeParse({
        code: r.code ?? "",
        name: r.name ?? "",
        nameAr: r.name_ar,
        taxId: r.vat_number,
        contactName: r.contact_name,
        email: r.email,
        phone: r.phone,
        address: r.address,
        paymentTermsDays: r.payment_terms_days,
        leadTimeDays: r.lead_time_days,
        currency: r.currency,
      });
      if (!v.success) {
        errors.push(...issuesOf(row, v.error, columns));
        continue;
      }
      dup(row, v.data.code);
      let currency: string | null = null;
      if (v.data.currency && v.data.currency !== ctx.baseCurrency)
        try {
          assertDocumentCurrency(ctx, v.data.currency);
          currency = v.data.currency;
        } catch (error) {
          errors.push(
            ...rowErrors(row, error, () => "currency").map((e) => ({ ...e, column: "currency" })),
          );
          continue;
        }
      rows.push({ ...v.data, currency });
    }
    finish(errors);
    // Waits for a second person's approval when the organization asks for it (ADR-091).
    const status = await initialSupplierStatus(tx, ctx);
    for (const data of rows) {
      const s = await tx.supplier.create({
        data: {
          ...data,
          organizationId: org,
          status,
          createdByUserId: ctx.userId,
        },
        select: { id: true, code: true },
      });
      if (status === "PENDING_APPROVAL") await notifySupplierWaiting(tx, ctx, s);
    }
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.imported",
      entityType: "supplier",
      changes: { count: rows.length, status },
    });
    return rows.length;
  });
}

// ─── Warehouses ───

export async function importWarehouses(ctx: TenantContext, text: string) {
  if (!holdsAnyGrant(ctx.grants, "warehouses.manage")) throw forbidden();
  return runImport(ctx, text, ["branch_code", "code", "name", "type"], async (tx, records) => {
    const org = ctx.organizationId;
    const branches = new Map(
      (
        await tx.branch.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true },
        })
      ).map((b) => [b.code.toUpperCase(), b.id]),
    );
    const errors: RowError[] = [];
    const dup = duplicateCheck(
      errors,
      new Set(
        (
          await tx.warehouse.findMany({ where: { organizationId: org }, select: { code: true } })
        ).map((w) => w.code.toUpperCase()),
      ),
    );
    const rows: Array<{
      branchId: string;
      code: string;
      name: string;
      type: (typeof WAREHOUSE_TYPES)[number];
    }> = [];
    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const branchCell = cell(r, "branch_code").toUpperCase();
      const branchId = branches.get(branchCell);
      if (!branchId) {
        errors.push({
          row,
          column: "branch_code",
          message: branchCell ? "unknownBranch" : "required",
        });
        continue;
      }
      if (!hasPermission(ctx.grants, "warehouses.manage", { branchId })) {
        errors.push({ row, column: "branch_code", message: "branchNotYours" });
        continue;
      }
      const typeCell = cell(r, "type");
      const v = warehouseSchema.safeParse({
        branchId,
        code: r.code ?? "",
        name: r.name ?? "",
        type: typeCell.toUpperCase().replace(/[\s-]+/g, "_"),
      });
      if (!v.success) {
        errors.push(
          ...issuesOf(
            row,
            v.error,
            { code: "code", name: "name", type: "type" },
            {
              type: { cell: typeCell, allowed: WAREHOUSE_TYPES },
            },
          ),
        );
        continue;
      }
      dup(row, v.data.code);
      rows.push(v.data);
    }
    finish(errors);
    await tx.warehouse.createMany({
      data: rows.map((w) => ({
        ...w,
        organizationId: org,
        createdByUserId: ctx.userId,
        updatedByUserId: ctx.userId,
      })),
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "warehouse.imported",
      entityType: "warehouse",
      changes: { count: rows.length },
    });
    return rows.length;
  });
}

// ─── Storage locations ───

export async function importLocations(ctx: TenantContext, text: string) {
  if (!holdsAnyGrant(ctx.grants, "warehouses.manage")) throw forbidden();
  return runImport(
    ctx,
    text,
    ["warehouse_code", "code", "name", "temperature_zone"],
    async (tx, records) => {
      const org = ctx.organizationId;
      const warehouses = new Map(
        (
          await tx.warehouse.findMany({
            where: { organizationId: org, archivedAt: null },
            select: { id: true, code: true, branchId: true },
          })
        ).map((w) => [w.code.toUpperCase(), w]),
      );
      const errors: RowError[] = [];
      const dup = duplicateCheck(
        errors,
        new Set(
          (
            await tx.storageLocation.findMany({
              where: { organizationId: org },
              select: { warehouseId: true, code: true },
            })
          ).map((l) => `${l.warehouseId}:${l.code.toUpperCase()}`),
        ),
      );
      const rows: Array<Record<string, string>> = [];
      for (const [i, r] of records.entries()) {
        const row = i + 1;
        const whCell = cell(r, "warehouse_code").toUpperCase();
        const wh = warehouses.get(whCell);
        if (!wh) {
          errors.push({
            row,
            column: "warehouse_code",
            message: whCell ? "unknownWarehouse" : "required",
          });
          continue;
        }
        if (
          !hasPermission(ctx.grants, "warehouses.manage", {
            branchId: wh.branchId,
            warehouseId: wh.id,
          })
        ) {
          errors.push({ row, column: "warehouse_code", message: "warehouseNotYours" });
          continue;
        }
        const zoneCell = cell(r, "temperature_zone");
        const useCell = cell(r, "zone");
        const v = locationSchema.safeParse({
          code: r.code ?? "",
          name: r.name ?? "",
          temperatureZone: storageFrom(zoneCell),
          zone: useCell ? useCell.toUpperCase() : "STORAGE",
        });
        if (!v.success) {
          errors.push(
            ...issuesOf(
              row,
              v.error,
              { code: "code", name: "name", temperatureZone: "temperature_zone", zone: "zone" },
              {
                temperatureZone: { cell: zoneCell, allowed: TEMPERATURE_ZONES },
                zone: { cell: useCell, allowed: LOCATION_ZONES },
              },
            ),
          );
          continue;
        }
        dup(row, `${wh.id}:${v.data.code}`);
        rows.push({ ...v.data, warehouseId: wh.id } as Record<string, string>);
      }
      finish(errors);
      await tx.storageLocation.createMany({
        data: rows.map((l) => ({
          organizationId: org,
          warehouseId: l.warehouseId,
          code: l.code,
          name: l.name,
          temperatureZone: l.temperatureZone as (typeof TEMPERATURE_ZONES)[number],
          zone: l.zone as (typeof LOCATION_ZONES)[number],
          createdByUserId: ctx.userId,
          updatedByUserId: ctx.userId,
        })),
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "location.imported",
        entityType: "storage_location",
        changes: { count: rows.length },
      });
      return rows.length;
    },
  );
}

// ─── Equipment ───

export async function importEquipment(ctx: TenantContext, text: string) {
  if (!holdsAnyGrant(ctx.grants, "foodsafety.manage")) throw forbidden();
  return runImport(ctx, text, ["branch_code", "code", "name", "type"], async (tx, records) => {
    const org = ctx.organizationId;
    const branches = new Map(
      (
        await tx.branch.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true },
        })
      ).map((b) => [b.code.toUpperCase(), b.id]),
    );
    const errors: RowError[] = [];
    const dup = duplicateCheck(
      errors,
      new Set(
        (
          await tx.equipment.findMany({
            where: { organizationId: org },
            select: { branchId: true, code: true },
          })
        ).map((e) => `${e.branchId}:${e.code.toUpperCase()}`),
      ),
    );
    const columns: Record<string, string> = {
      code: "code",
      name: "name",
      type: "type",
      serialNumber: "serial_number",
      location: "location",
      calibrationIntervalDays: "calibration_interval_days",
      maintenanceIntervalDays: "maintenance_interval_days",
    };
    const rows: Array<ReturnType<typeof equipmentSchema.parse>> = [];
    for (const [i, r] of records.entries()) {
      const row = i + 1;
      const branchCell = cell(r, "branch_code").toUpperCase();
      const branchId = branches.get(branchCell);
      if (!branchId) {
        errors.push({
          row,
          column: "branch_code",
          message: branchCell ? "unknownBranch" : "required",
        });
        continue;
      }
      if (!hasPermission(ctx.grants, "foodsafety.manage", { branchId })) {
        errors.push({ row, column: "branch_code", message: "branchNotYours" });
        continue;
      }
      const typeCell = cell(r, "type");
      const v = equipmentSchema.safeParse({
        branchId,
        code: r.code ?? "",
        name: r.name ?? "",
        type: typeCell.toUpperCase().replace(/[\s-]+/g, "_"),
        serialNumber: r.serial_number,
        location: r.location,
        calibrationIntervalDays: r.calibration_interval_days,
        maintenanceIntervalDays: r.maintenance_interval_days,
      });
      if (!v.success) {
        errors.push(
          ...issuesOf(row, v.error, columns, {
            type: { cell: typeCell, allowed: EQUIPMENT_TYPES },
          }),
        );
        continue;
      }
      dup(row, `${branchId}:${v.data.code}`);
      rows.push(v.data);
    }
    finish(errors);
    await tx.equipment.createMany({
      data: rows.map((e) => ({
        organizationId: org,
        branchId: e.branchId,
        code: e.code,
        name: e.name,
        type: e.type,
        serialNumber: e.serialNumber ?? null,
        location: e.location ?? null,
        calibrationIntervalDays: e.calibrationIntervalDays,
        maintenanceIntervalDays: e.maintenanceIntervalDays,
        createdByUserId: ctx.userId,
      })),
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "equipment.imported",
      entityType: "equipment",
      changes: { count: rows.length },
    });
    return rows.length;
  });
}

// ─── Minimum and maximum stock levels ───

export async function importStockLevels(ctx: TenantContext, text: string) {
  if (!holdsAnyGrant(ctx.grants, "purchasing.manage")) throw forbidden();
  assertPermission(ctx.grants, "catalog.view");
  return runImport(
    ctx,
    text,
    ["warehouse_code", "sku", "min_quantity", "max_quantity"],
    async (tx, records) => {
      const org = ctx.organizationId;
      const warehouses = new Map(
        (
          await tx.warehouse.findMany({
            where: { organizationId: org, archivedAt: null },
            select: { id: true, code: true, branchId: true },
          })
        ).map((w) => [w.code.toUpperCase(), w]),
      );
      const products = new Map(
        (
          await tx.product.findMany({
            where: { organizationId: org, archivedAt: null },
            select: { id: true, sku: true },
          })
        ).map((p) => [p.sku.toUpperCase(), p.id]),
      );
      const units = new Map((await loadUnits(tx, ctx)).map((u) => [u.code.toLowerCase(), u.id]));
      const loaded = new Map<string, Awaited<ReturnType<typeof findProduct>>>();
      const errors: RowError[] = [];
      const seen = new Set<string>();
      const rows: Array<{ warehouseId: string; productId: string; min: Decimal; max: Decimal }> =
        [];
      const number = /^\d+(\.\d{1,6})?$/;
      for (const [i, r] of records.entries()) {
        const row = i + 1;
        const wh = warehouses.get(cell(r, "warehouse_code").toUpperCase());
        const productId = products.get(cell(r, "sku").toUpperCase());
        const unitCell = cell(r, "unit");
        const minCell = cell(r, "min_quantity");
        const maxCell = cell(r, "max_quantity");
        let bad = false;
        const push = (column: string, message: string) => {
          errors.push({ row, column, message });
          bad = true;
        };
        if (!wh) push("warehouse_code", "unknownWarehouse");
        else if (
          !hasPermission(ctx.grants, "purchasing.manage", {
            branchId: wh.branchId,
            warehouseId: wh.id,
          })
        )
          push("warehouse_code", "warehouseNotYours");
        if (!productId) push("sku", "unknownSku");
        const uomId = unitCell ? units.get(unitCell.toLowerCase()) : undefined;
        if (unitCell && !uomId) push("unit", "unknownUnit");
        if (!number.test(minCell)) push("min_quantity", "invalidDecimal");
        if (!number.test(maxCell) || new Decimal(maxCell || "0").isZero())
          push("max_quantity", "invalidDecimal");
        if (bad || !wh || !productId) continue;
        const key = `${wh.id}:${productId}`;
        if (seen.has(key)) {
          push("sku", "levelDuplicateInFile");
          continue;
        }
        seen.add(key);
        let product = loaded.get(productId);
        if (!product) loaded.set(productId, (product = await findProduct(tx, ctx, productId)));
        try {
          const unit = uomId ?? product.baseUomId;
          const toBase = async (q: string) =>
            new Decimal(q).isZero()
              ? new Decimal(0)
              : quantityInBaseUnit(tx, ctx, product!, unit, q);
          const min = await toBase(minCell);
          const max = await toBase(maxCell);
          if (max.lessThan(min)) {
            push("max_quantity", "REORDER_MAX_BELOW_MIN");
            continue;
          }
          rows.push({ warehouseId: wh.id, productId, min, max });
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          errors.push(
            ...rowErrors(row, error, () => "unit").map((e) => ({ ...e, column: "unit" })),
          );
        }
      }
      finish(errors);
      for (const l of rows)
        await tx.reorderRule.upsert({
          where: {
            organizationId_warehouseId_productId: {
              organizationId: org,
              warehouseId: l.warehouseId,
              productId: l.productId,
            },
          },
          create: {
            organizationId: org,
            warehouseId: l.warehouseId,
            productId: l.productId,
            minQuantityBase: l.min.toFixed(),
            maxQuantityBase: l.max.toFixed(),
          },
          update: { minQuantityBase: l.min.toFixed(), maxQuantityBase: l.max.toFixed() },
        });
      await recordAudit(tx, actorOf(ctx), {
        action: "reorder_rule.imported",
        entityType: "warehouse",
        changes: { count: rows.length },
      });
      return rows.length;
    },
  );
}
