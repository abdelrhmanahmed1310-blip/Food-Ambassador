import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/csv";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import { addRecipePrice, updateRecipeSettings } from "@/modules/recipes/menu";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentPerformance } from "./performance";
import { PERFORMANCE_HEADERS, agentPerformanceCsv } from "./performance-export";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** Agent performance as CSV (ADR-170). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-performance-export"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "KIT", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const tomato = (
    await createProduct(ctx, {
      sku: "TOMATO",
      nameEn: "Tomato",
      type: "RAW_MATERIAL",
      baseUomId: units.kg,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId,
    productId: tomato,
    quantity: "10",
    uomId: units.kg,
    unitCost: "20",
  });
  const r = await createRecipe(ctx, {
    code: "SALAD",
    name: "Salad",
    type: "DISH",
    yieldQuantity: "1",
    yieldUomId: units.each,
    portions: "1",
  });
  await addIngredient(ctx, r!.versionId, {
    item: `product:${tomato}`,
    quantity: "0.5",
    uomId: units.kg,
  });
  await activateVersion(ctx, r!.versionId);
  await addRecipePrice(ctx, r!.id, { price: "25", effectiveFrom: businessDate(ctx.timeZone) });
  await updateRecipeSettings(ctx, { targetPercent: "30" });
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  await runAgentNow(ctx, "MENU_MARGIN");
  const [p] = (await listProposals(ctx)).items;
  await decideProposal(ctx, p.id, { decision: "REJECT", reason: "BAD_TIMING" });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("agent performance export (ADR-170)", () => {
  it("has a row per agent and month with the page's figures", async () => {
    const rows = parseCsv((await agentPerformanceCsv(ctx, 3)).replace(/^﻿/, ""));
    expect(rows[0]).toEqual([...PERFORMANCE_HEADERS]);
    const month = businessDate(ctx.timeZone).slice(0, 7);
    const col = (name: (typeof PERFORMANCE_HEADERS)[number]) => PERFORMANCE_HEADERS.indexOf(name);
    const menu = rows.filter((r) => r[col("agent")] === "MENU_MARGIN");
    expect(menu).toHaveLength(3);
    const now = menu.find((r) => r[col("month")] === month)!;
    expect([now[col("runs")], now[col("rejected")], now[col("approval_percent")]]).toEqual([
      "1",
      "1",
      "0",
    ]);
    expect(Number(now[col("proposals")])).toBeGreaterThanOrEqual(1);
    // A month with nothing decided has no approval percent.
    expect(menu.find((r) => r[col("month")] !== month)![col("approval_percent")]).toBe("");
  });

  it("counts rejection reasons month by month (ADR-172)", async () => {
    const [menu] = (await agentPerformance(ctx, 3)).filter((a) => a.kind === "MENU_MARGIN");
    const month = businessDate(ctx.timeZone).slice(0, 7);
    expect(menu.reasonsByMonth.map((m) => m.month)).toHaveLength(3);
    expect(menu.reasonsByMonth.at(-1)).toEqual({
      month,
      reasons: [{ reason: "BAD_TIMING", count: 1 }],
    });
    expect(menu.reasonsByMonth[0].reasons).toEqual([]);
  });

  it("is only for people who may see the agents", async () => {
    const cook = (await addMember(ctx, "kitchen", {}, "perf-export-cook")).ctx;
    await expectAppError(agentPerformanceCsv(cook), "FORBIDDEN");
  });
});
