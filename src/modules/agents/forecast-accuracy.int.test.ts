import { beforeAll, describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { postDocument } from "@/modules/inventory/posting";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { saveReorderRule } from "@/modules/procurement/reorder";
import { createSupplier, saveSupplierProduct } from "@/modules/procurement/suppliers";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { createTenant } from "../../../test/support/factories";
import { getRun, runAgentNow, updateAgent } from "./service";

/** How the demand forecasts held up, in the replenishment agent's run (ADR-254). */

let ctx: TenantContext;
let main: string;
let kg: string;
let seq = 0;

async function consumeOn(date: string, productId: string, quantity: number) {
  if (quantity === 0) return;
  await withTenantTx(ctx.organizationId, (tx) =>
    postDocument(
      tx,
      ctx,
      { type: "CONSUMPTION", warehouseId: main, occurredAt: new Date(`${date}T10:00:00Z`) },
      [
        {
          movementType: "CONSUMPTION",
          warehouseId: main,
          productId,
          quantityDelta: new Decimal(-quantity),
          locationId: null,
          lotId: null,
          stockStatus: "AVAILABLE",
          enteredQuantity: new Decimal(-quantity),
          enteredUomId: kg,
          postingKey: `accuracy-test:${++seq}`,
        },
      ],
      { year: Number(date.slice(0, 4)) },
    ),
  );
}

const run = async (settings: Record<string, unknown> = {}) => {
  await updateAgent(ctx, "REPLENISHMENT", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: 5,
    settings,
  });
  return getRun(ctx, (await runAgentNow(ctx, "REPLENISHMENT")).runId);
};
const finding = (r: Awaited<ReturnType<typeof run>>, code: string) =>
  (r.findings as Array<{ code: string; params: Record<string, unknown> }>).find(
    (f) => f.code === code,
  );

beforeAll(async () => {
  ({ ctx } = await createTenant("forecast-accuracy"));
  const today = businessDate(ctx.timeZone);
  kg = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id])).kg!;
  const branchId = (
    await createBranch(ctx, { code: "CK", name: "Kitchen", type: "CENTRAL_KITCHEN" })
  ).id;
  main = (await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })).id;
  const steady = (
    await createProduct(ctx, {
      sku: "STEADY",
      nameEn: "Steady",
      type: "RAW_MATERIAL",
      baseUomId: kg,
    })
  ).id;
  const erratic = (
    await createProduct(ctx, {
      sku: "ERRATIC",
      nameEn: "Erratic",
      type: "RAW_MATERIAL",
      baseUomId: kg,
    })
  ).id;
  const mill = (await createSupplier(ctx, { code: "MILL", name: "Mill" })).id;
  for (const productId of [steady, erratic]) {
    await saveSupplierProduct(ctx, mill, {
      productId,
      purchaseUomId: kg,
      lastUnitPrice: "5",
      leadTimeDays: "2",
    });
    await postOpeningBalance(ctx, {
      warehouseId: main,
      productId,
      quantity: "5000",
      uomId: kg,
      unitCost: "5",
    });
    await saveReorderRule(ctx, {
      warehouseId: main,
      productId,
      uomId: kg,
      minQuantity: "5",
      maxQuantity: "50",
    });
  }
  // Six weeks: STEADY uses 10 kg every day; ERRATIC 0 or 60 kg in no weekly pattern.
  const spikes = new Set([41, 37, 30, 29, 22, 17, 13, 12, 6, 2]);
  for (let back = 42; back >= 1; back--) {
    const date = addDays(today, -back);
    await consumeOn(date, steady, 10);
    await consumeOn(date, erratic, spikes.has(back) ? 60 : 0);
  }
});

describe("forecast accuracy check", () => {
  it("on min/max: which products could be ordered by forecast, and which forecasts were off", async () => {
    const r = await run();
    expect(finding(r, "FORECAST_RELIABLE")?.params).toMatchObject({
      count: 1,
      examples: "MAIN/STEADY (0%)",
    });
    expect(finding(r, "FORECAST_UNRELIABLE")?.params).toMatchObject({
      count: 1,
      basis: "MIN_MAX",
      examples: expect.stringMatching(/^MAIN\/ERRATIC \(\d+%\)$/),
    });
  });

  it("on forecast: warns about the unreliable ones; 0 switches it off", async () => {
    const r = await run({ basis: "FORECAST" });
    expect(r.findings).toContainEqual(
      expect.objectContaining({ code: "FORECAST_UNRELIABLE", severity: "WARNING" }),
    );
    expect(finding(r, "FORECAST_RELIABLE")).toBeUndefined();
    const off = await run({ forecastErrorPercent: 0 });
    expect(finding(off, "FORECAST_UNRELIABLE")).toBeUndefined();
    expect(finding(off, "FORECAST_RELIABLE")).toBeUndefined();
  });
});
