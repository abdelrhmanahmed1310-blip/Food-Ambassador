import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { declareAllergens } from "@/modules/nutrition/service";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The master data quality agent (ADR-246). */

let ctx: TenantContext;
let rice: string;

const run = async () => getRun(ctx, (await runAgentNow(ctx, "MASTER_DATA")).runId);
const finding = (r: Awaited<ReturnType<typeof run>>, code: string) =>
  (r.findings as Array<{ code: string; params: Record<string, unknown> }>).find(
    (f) => f.code === code,
  );

beforeAll(async () => {
  ({ ctx } = await createTenant("master-data"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const product = async (sku: string, nameEn: string, type: string, baseUomId: string) =>
    (await createProduct(ctx, { sku, nameEn, type, baseUomId })).id;
  rice = await product("RICE-A", "Basmati rice", "RAW_MATERIAL", units.kg!);
  const rice2 = await product("RICE-B", "BASMATI RICE.", "RAW_MATERIAL", units.kg!);
  const oil = await product("OIL", "Olive oil", "RAW_MATERIAL", units.l!);
  await product("BOX", "Takeaway box", "PACKAGING", units.each!);
  const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  await saveSupplierProduct(ctx, mill, {
    productId: rice,
    purchaseUomId: units.kg,
    lastUnitPrice: "9",
  });
  await saveSupplierProduct(ctx, mill, {
    productId: rice2,
    purchaseUomId: units.kg,
    lastUnitPrice: "9",
  });
  // Olive oil is kept in litres and bought by the kilo; the conversion that allowed
  // it is removed later (data from before, or a conversion deleted since).
  const db = getDb();
  const conversion = await db.productUomConversion.create({
    data: {
      organizationId: ctx.organizationId,
      productId: oil,
      uomId: units.kg!,
      factorToBase: "1.1",
    },
  });
  await saveSupplierProduct(ctx, mill, {
    productId: oil,
    purchaseUomId: units.kg,
    lastUnitPrice: "30",
  });
  await db.productUomConversion.delete({ where: { id: conversion.id } });
  await declareAllergens(ctx, rice, {
    source: "SUPPLIER_SPEC",
    reference: "Spec 1",
    statements: { GLUTEN: "FREE_FROM" },
  });
  await updateAgent(ctx, "MASTER_DATA", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
});

describe("master data quality agent", () => {
  it("reports gaps in the catalog", async () => {
    const r = await run();
    expect(r.status).toBe("SUCCEEDED");
    // The box has no supplier item at all.
    expect(finding(r, "PRODUCTS_NO_SUPPLIER_PRICE")?.params).toMatchObject({
      count: 1,
      examples: "BOX",
    });
    expect(finding(r, "UNIT_NOT_CONVERTIBLE")?.params).toMatchObject({
      count: 1,
      examples: "OIL (MILL: kg → l)",
    });
    // RICE-A has a statement; RICE-B and OIL have none.
    expect(finding(r, "PRODUCTS_NO_ALLERGENS")?.params).toMatchObject({
      count: 2,
      examples: "OIL, RICE-B",
    });
    expect(finding(r, "PRODUCTS_NO_CATEGORY")?.params).toMatchObject({ count: 4 });
    expect(finding(r, "LIKELY_DUPLICATES")?.params).toMatchObject({
      count: 1,
      examples: "RICE-A = RICE-B",
    });
  });

  it("proposes a look at likely duplicates, decided by whoever keeps the catalog", async () => {
    const open = await listProposals(ctx, { kind: "DATA_FIX", mine: false });
    expect(open.items).toHaveLength(1);
    const p = open.items[0]!;
    expect(p).toMatchObject({ title: "RICE-A · RICE-B", entityId: rice });
    expect((p.detail as { products: Array<{ sku: string }> }).products.map((x) => x.sku)).toEqual([
      "RICE-A",
      "RICE-B",
    ]);
    // A second run keeps the one open proposal.
    await run();
    expect((await listProposals(ctx, { kind: "DATA_FIX", mine: false })).items).toHaveLength(1);
    const analyst = (await addMember(ctx, "analyst", {}, "md-analyst")).ctx;
    await expectAppError(decideProposal(analyst, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE", note: "Merged into RICE-A" });
    expect((await listProposals(ctx, { status: "APPROVED", mine: false })).outcomes[p.id]).toBe(
      undefined,
    );
  });

  it("leaves out what its settings switch off", async () => {
    await updateAgent(ctx, "MASTER_DATA", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { checkAllergens: false, proposeDuplicates: false },
    });
    const r = await run();
    expect(finding(r, "PRODUCTS_NO_ALLERGENS")).toBeUndefined();
    expect(finding(r, "LIKELY_DUPLICATES")).toBeUndefined();
    expect(finding(r, "PRODUCTS_NO_SUPPLIER_PRICE")).toBeDefined();
  });
});
