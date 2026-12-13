import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createApiClient } from "@/modules/api/clients";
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
import { previewAgent, updateAgent } from "./service";

/** Agent previews (ADR-185). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-preview"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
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
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("agent previews (ADR-185)", () => {
  it("shows what an agent would find and propose, and saves nothing", async () => {
    // Off, never saved: its defaults.
    const p = await previewAgent(ctx, "MENU_MARGIN");
    expect(p.findings.map((f) => f.code)).toContain("ABOVE_TARGET");
    expect(p.proposals.map((x) => x.kind)).toContain("PRICE_CHANGE");
    // Settings as typed, without saving them.
    const typed = await previewAgent(ctx, "MENU_MARGIN", {
      proposeRecipeChanges: false,
      effectiveInDays: "3",
    });
    expect(typed.proposals.every((x) => x.kind === "PRICE_CHANGE")).toBe(true);
    const db = getDb();
    expect(await db.agentRun.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    expect(await db.agentProposal.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    await expectAppError(
      previewAgent(ctx, "MENU_MARGIN", { effectiveInDays: "99" }),
      "VALIDATION_FAILED",
    );
  });

  it("drafts nothing even for an agent set to prepare drafts", async () => {
    await updateAgent(ctx, "REPLENISHMENT", {
      enabled: false,
      autonomy: "DRAFT",
      runHour: "6",
      settings: {},
    });
    await previewAgent(ctx, "REPLENISHMENT");
    expect(
      await getDb().purchaseOrder.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(0);
  });

  it("is for settings managers, over the app and MCP", async () => {
    const cook = (await addMember(ctx, "kitchen", {}, "preview-cook")).ctx;
    await expectAppError(previewAgent(cook, "MENU_MARGIN"), "FORBIDDEN");
    const key = (await createApiClient(ctx, { name: "Read", scopes: ["mcp:read"] })).key;
    const res = await POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "preview_agent", arguments: { agent: "MENU_MARGIN" } },
        }),
      }),
    );
    const body = (await res.json()) as {
      result: { structuredContent: { proposals: Array<{ kind: string }> } };
    };
    expect(body.result.structuredContent.proposals.map((x) => x.kind)).toContain("PRICE_CHANGE");
  });
});
