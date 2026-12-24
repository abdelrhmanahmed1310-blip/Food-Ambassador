import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { createWarehouse } from "@/modules/sites/warehouses";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { logComplaint } from "@/modules/foodsafety/quality";
import { addRecord, createCheckpoint } from "@/modules/foodsafety/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { canSeeControlTower, controlTower } from "./service";

/** The AI Control Tower (ADR-300). */

let ctx: TenantContext;
let cairo: string;
let giza: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("tower"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  giza = (await createBranch(ctx, { code: "GIZ", name: "Giza", type: "RESTAURANT" })).id;
  const fridge = (
    await createCheckpoint(ctx, {
      branchId: cairo,
      code: "FR1",
      name: "Fridge",
      kind: "FRIDGE",
      maxCelsius: "5",
    })
  ).id;
  for (const v of ["3", "4", "2"])
    await addRecord(ctx, { type: "TEMPERATURE", checkpointId: fridge, valueCelsius: v });
  // The warm reading opens a non-conformance of its own.
  await addRecord(ctx, {
    type: "TEMPERATURE",
    checkpointId: fridge,
    valueCelsius: "9",
    correctiveNote: "Moved stock",
  });
  await raiseNonConformance(ctx, {
    branchId: cairo,
    title: "Glass in the prep area",
    description: "Broken jar near the salad station",
    severity: "CRITICAL",
  });
  await logComplaint(ctx, {
    branchId: cairo,
    receivedOn: businessDate(ctx.timeZone),
    channel: "ONLINE",
    category: "HYGIENE",
    description: "Dirty table",
  });
});

describe("control tower (ADR-300)", () => {
  it("reads figures from the records, labels where each comes from, worst first", async () => {
    const tower = await controlTower(ctx);
    const tile = (k: string) => tower.tiles.find((t) => t.key === k)!;
    expect(tile("RECORDS_IN_SPEC")).toMatchObject({
      value: "75",
      provenance: "CALCULATED",
      band: "FAIR",
      link: "food-safety/records",
    });
    expect(tile("CRITICAL_NCS")).toMatchObject({ value: "1", provenance: "ACTUAL", band: "POOR" });
    expect(tile("OPEN_NCS").value).toBe("2");
    expect(tile("OPEN_COMPLAINTS").value).toBe("1");
    // Nothing recorded: no data, never a clean result.
    expect(tile("AUDIT_CRITICAL_FINDINGS")).toMatchObject({ value: null, band: "NONE" });
    expect(tile("FOOD_COST").value).toBeNull();
    expect(tile("CHECKLISTS_ON_TIME")).toMatchObject({ value: null, band: "NONE", days: 7 });
    expect(tile("EXPIRING_STOCK")).toMatchObject({ value: "0", unit: "MONEY", band: "GOOD" });
    expect(tower.tiles[0].band).toBe("POOR");
    expect(tower.tiles.at(-1)!.band).toBe("NONE");
  });

  it("values available stock expiring within 7 days at average cost", async () => {
    const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
    const wh = (
      await createWarehouse(ctx, { branchId: cairo, code: "CW", name: "Cairo store", type: "MAIN" })
    ).id;
    const milk = (
      await createProduct(ctx, {
        sku: "MILK",
        nameEn: "Milk",
        type: "RAW_MATERIAL",
        baseUomId: units.kg,
        lotTracking: "LOT_AND_EXPIRY",
      })
    ).id;
    const today = businessDate(ctx.timeZone);
    const lot = (code: string, days: number, quantity: string) =>
      postOpeningBalance(ctx, {
        warehouseId: wh,
        productId: milk,
        lotCode: code,
        expiresOn: addDays(today, days),
        quantity,
        uomId: units.kg,
        unitCost: "10",
      });
    await lot("SOON", 3, "12");
    await lot("LATER", 30, "50");
    await lot("GONE", -1, "5");
    const tile = (await controlTower(ctx)).tiles.find((t) => t.key === "EXPIRING_STOCK")!;
    // Only the lot expiring in 3 days: 12 kg at 10; expired and later lots are left out.
    expect(tile).toMatchObject({ value: "120.00", band: "FAIR", days: 7 });
  });

  it("shows a person only what they may see", async () => {
    const cashier = await addMember(ctx, "cashier", { scopeType: "BRANCH", branchId: giza });
    expect(canSeeControlTower(cashier.ctx)).toBe(false);
    await expectAppError(controlTower(cashier.ctx), "FORBIDDEN");
    const quality = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: giza });
    expect(canSeeControlTower(quality.ctx)).toBe(true);
    const tower = await controlTower(quality.ctx);
    const keys = tower.tiles.map((t) => t.key);
    // Giza's quality lead sees none of Cairo's issues, and no sales figures.
    expect(tower.tiles.find((t) => t.key === "OPEN_NCS")!.value).toBe("0");
    expect(tower.tiles.find((t) => t.key === "RECORDS_IN_SPEC")!.value).toBeNull();
    expect(keys).not.toContain("FOOD_COST");
    expect(keys).toContain("TRAINING_COMPLIANCE");
  });
});
