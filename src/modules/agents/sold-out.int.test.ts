import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { createMenuCategory, createMenuItem, setItemAvailability } from "@/modules/menu/service";
import { createRegister } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** The sold-out agent (ADR-290). */

let ctx: TenantContext;
let branchId: string;
let kitchen: string;
let each: string;
const ids: Record<string, string> = {};

const open = async () =>
  (await listProposals(ctx, { status: "OPEN", mine: false })).items.filter(
    (p) => p.kind === "AVAILABILITY",
  );
const marks = () =>
  getDb().menuItemUnavailable.findMany({
    where: { organizationId: ctx.organizationId, branchId },
    select: { itemId: true, soldOut: true },
  });
const stock = (code: string, quantity: string) =>
  postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId: ids[`p:${code}`]!,
    quantity,
    uomId: each,
    unitCost: "2",
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("sold-out"));
  each = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id])).each!;
  branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  kitchen = (
    await createWarehouse(ctx, { branchId, code: "K", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const menu = (await createMenuCategory(ctx, { name: "Menu" })).id;
  for (const code of ["FRIES", "COLA", "TEA"]) {
    ids[`p:${code}`] = (
      await createProduct(ctx, { sku: code, nameEn: code, type: "FINISHED_GOOD", baseUomId: each })
    ).id;
    ids[code] = (
      await createMenuItem(ctx, {
        code,
        name: code,
        categoryId: menu,
        kind: "ITEM",
        productId: ids[`p:${code}`],
      })
    ).id;
  }
  await stock("FRIES", "2");
  // Tea is not offered at this branch: not the agent's to change.
  await setItemAvailability(ctx, ids.TEA!, branchId, false);
  await createRegister(ctx, { branchId, warehouseId: kitchen, code: "TILL1", name: "Till" });
  await updateAgent(ctx, "SOLD_OUT", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "10",
    settings: { minUnits: "1", backUnits: "3" },
  });
});

describe("sold-out agent (ADR-290)", () => {
  it("proposes an item the stock cannot make as sold out at the branch", async () => {
    const r = await runAgentNow(ctx, "SOLD_OUT");
    expect(r.error).toBeUndefined();
    const [p] = await open();
    expect(p.branchId).toBe(branchId);
    expect(p.detail).toMatchObject({
      branch: "RYD",
      item: "COLA",
      available: false,
      units: 0,
      short: ["COLA"],
    });
    // Someone who neither manages the menu nor the branch's POS cannot decide it.
    const viewer = (await addMember(ctx, "finance", {}, "sold-out-finance")).ctx;
    await expectAppError(decideProposal(viewer, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    expect(await marks()).toEqual(
      expect.arrayContaining([
        { itemId: ids.COLA, soldOut: true },
        { itemId: ids.TEA, soldOut: false },
      ]),
    );
  });

  it("puts it back once the stock can make enough, leaving items not offered alone", async () => {
    await stock("COLA", "2");
    await runAgentNow(ctx, "SOLD_OUT");
    expect(await open()).toEqual([]);
    await stock("COLA", "5");
    await runAgentNow(ctx, "SOLD_OUT");
    const [p] = await open();
    expect(p.detail).toMatchObject({ item: "COLA", available: true, units: 7 });
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    expect(await marks()).toEqual([{ itemId: ids.TEA, soldOut: false }]);
  });

  it("marks them itself once trusted, within its limits", async () => {
    await updateAgent(ctx, "SOLD_OUT", {
      enabled: true,
      autonomy: "ACT",
      runHour: "10",
      settings: { minUnits: "3", backUnits: "5", maxActionsPerRun: "5", holdHours: "0" },
    });
    await runAgentNow(ctx, "SOLD_OUT");
    // Fries: 2 left, below 3.
    expect(await marks()).toEqual(expect.arrayContaining([{ itemId: ids.FRIES, soldOut: true }]));
  });
});
