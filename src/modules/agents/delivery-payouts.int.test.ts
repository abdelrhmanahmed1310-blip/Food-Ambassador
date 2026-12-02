import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { sign } from "@/modules/integrations/crypto";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { addMenuItemPrice, createMenuCategory, createMenuItem } from "@/modules/menu/service";
import { createStation } from "@/modules/pos/kitchen";
import { createRegister, openShift } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";
import { agentSettingsView, updateAgentSettings } from "./settings-io";
import { getDeliveryPayout, importDeliveryPayout } from "@/modules/delivery/payouts";
import {
  acceptDeliveryOrder,
  createDeliveryConnector,
  handleDeliveryInbound,
  setDeliveryMap,
} from "@/modules/delivery/service";

/** The delivery payouts agent (ADR-205), on the same statement as the payouts tests. */

let ctx: TenantContext;
let other: TenantContext;
let finance: TenantContext;
let cashier: TenantContext;
const H = "order_id,description,gross,commission,fees,vat_on_fees,net\n";
const TZ = "Asia/Riyadh";

let connector: { id: string; publicId: string; secret: string };
async function send(payload: unknown) {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const r = await handleDeliveryInbound({
    publicId: connector.publicId,
    body,
    headers: {
      timestamp,
      signature: sign(connector.secret, timestamp, body),
      idempotencyKey: randomUUID(),
    },
  });
  expect(r.status).toBe(200);
  return String(r.body.deliveryOrderId);
}
/** A platform order of `count` colas at 15 each, placed at `placedAt`; accepted unless cancelled first. */
async function order(externalId: string, count: number, placedAt: string, cancel = false) {
  const id = await send({
    event: "order.placed",
    order: {
      id: externalId,
      placedAt,
      items: [{ externalId: "COLA", name: "Cola", quantity: count, unitPrice: "15" }],
      total: String(15 * count),
    },
  });
  if (cancel) await send({ event: "order.cancelled", order: { id: externalId } });
  else await acceptDeliveryOrder(ctx, id);
}
const input = (reference: string, over: Record<string, string> = {}) => ({
  connectorId: connector.id,
  reference,
  periodFrom: "2026-10-01",
  periodTo: "2026-10-07",
  ...over,
});

beforeAll(async () => {
  ({ ctx } = await createTenant("payouts-agent", { baseCurrency: "SAR", timeZone: TZ }));
  ({ ctx: other } = await createTenant("payouts-agent-other", {
    baseCurrency: "SAR",
    timeZone: TZ,
  }));
  ({ ctx: finance } = await addMember(ctx, "finance"));
  ({ ctx: cashier } = await addMember(ctx, "cashier"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const kitchen = (
    await createWarehouse(ctx, { branchId, code: "KIT", name: "Kitchen", type: "KITCHEN_STORE" })
  ).id;
  const productId = (
    await createProduct(ctx, {
      sku: "COLA",
      nameEn: "Cola",
      type: "FINISHED_GOOD",
      baseUomId: units.each,
    })
  ).id;
  await postOpeningBalance(ctx, {
    warehouseId: kitchen,
    productId,
    quantity: "100",
    uomId: units.each,
    unitCost: "2",
  });
  const menu = (await createMenuCategory(ctx, { name: "Menu" })).id;
  const cola = (
    await createMenuItem(ctx, {
      code: "COLA",
      name: "Cola",
      categoryId: menu,
      kind: "ITEM",
      productId,
    })
  ).id;
  await addMenuItemPrice(ctx, cola, {
    channel: "DINE_IN",
    price: "15",
    effectiveFrom: businessDate(TZ),
  });
  const register = (
    await createRegister(ctx, { branchId, warehouseId: kitchen, code: "TILL1", name: "Till" })
  ).id;
  await openShift(ctx, register, { openingFloat: "0" });
  await createStation(ctx, {
    branchId,
    code: "PASS",
    name: "Pass",
    targetMinutes: "10",
    isDefault: "on",
  });
  connector = await createDeliveryConnector(ctx, {
    name: "HungerStation",
    platform: "HUNGERSTATION",
    registerId: register,
  });
  await setDeliveryMap(ctx, connector.id, { kind: "ITEM", externalId: "COLA", targetId: cola });
  // Riyadh is UTC+3: 2026-10-07 23:30 local is 20:30 UTC, inside the period; 2026-10-08 00:30 local is not.
  await order("A1", 3, "2026-10-01T09:00:00Z"); // 45
  await order("A2", 2, "2026-10-02T09:00:00Z"); // 30
  await order("A3", 1, "2026-10-03T09:00:00Z", true); // cancelled
  await order("A4", 4, "2026-10-07T20:30:00Z"); // 60
  await order("A5", 1, "2026-10-07T21:30:00Z"); // 15, after the period
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("delivery payouts agent (ADR-205)", () => {
  it("proposes one claim per payout, item by item, with a message to send", async () => {
    const r = await importDeliveryPayout(finance, input("ST-1", { receivedAmount: "60" }), {
      fileName: "st-1.csv",
      text: `${H}A1,,45.00,9,0,1.35,34.65\nA2,,29.00,5.8,0,0.87,22.33\nA3,,20,4,0,0.6,15.4\nZ9,,10,2,0,0.3,7.7\n,Marketing,0,0,10,1.5,-11.5\n`,
    });
    expect(r.ok).toBe(true);
    await updateAgent(ctx, "DELIVERY_PAYOUTS", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { agreedCommissionPercent: "20", minClaimAmount: "5" },
    });
    const run = await getRun(ctx, (await runAgentNow(ctx, "DELIVERY_PAYOUTS")).runId);
    expect(run.status).toBe("SUCCEEDED");
    expect(run.summary).toMatchObject({ payouts: 1, claims: 1 });
    expect(run.findings.map((f) => f.code)).toEqual(["PAYOUT_OWED"]);
    const [claim] = (await listProposals(finance)).items.filter((p) => p.kind === "PAYOUT_CLAIM");
    const d = claim.detail as {
      total: string;
      items: Array<{ reason: string; amount: string; order?: string }>;
      message: string;
    };
    // A4 not paid (60), A2 paid 29 against 30, 29.6 % commission and fees against 20 %
    // on 104 gross (10.00), and 60 received against a net of 68.58.
    expect(d.items.map((i) => [i.reason, i.amount])).toEqual([
      ["MISSING", "60.00"],
      ["SHORT", "1.00"],
      ["COMMISSION", "10.00"],
      ["BANK_SHORT", "8.58"],
    ]);
    expect(d.total).toBe("79.58");
    expect(d.message).toMatch(
      /^Payout ST-1 \(2026-10-01 to 2026-10-07\): we are owed 79\.58 SAR\./,
    );
    // One open claim per payout: running again proposes nothing new.
    await runAgentNow(ctx, "DELIVERY_PAYOUTS");
    expect(
      (await listProposals(finance)).items.filter((p) => p.kind === "PAYOUT_CLAIM"),
    ).toHaveLength(1);
    // Only those who manage payments see it; taking it on changes no record.
    expect((await listProposals(cashier)).items).toEqual([]);
    // Another organization sees nothing of it.
    expect((await listProposals(other)).items).toEqual([]);
    await decideProposal(finance, claim.id, { decision: "APPROVE" });
    if (r.ok) expect((await getDeliveryPayout(finance, r.payoutId)).payout.status).toBe("DRAFT");
  });

  it("claims nothing below the set amount", async () => {
    await updateAgent(ctx, "DELIVERY_PAYOUTS", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { minClaimAmount: "1000" },
    });
    const run = await getRun(ctx, (await runAgentNow(ctx, "DELIVERY_PAYOUTS")).runId);
    expect(run.summary).toMatchObject({ claims: 0 });
    expect(run.findings.map((f) => f.code)).toEqual(["PAYOUT_OWED"]);
  });

  it("uses a platform's own agreed rate in place of the general one (ADR-207)", async () => {
    // 29.6 % charged: under a general 30 %, but over HungerStation's own 20 %.
    const after = await updateAgentSettings(ctx, "DELIVERY_PAYOUTS", {
      settings: {
        minClaimAmount: "1",
        agreedCommissionPercent: 30,
        connectorRates: [{ platform: "HungerStation", agreedCommissionPercent: 20 }],
      },
    });
    expect(after.settings.connectorRates).toEqual([
      { platform: "HungerStation", agreedCommissionPercent: 20 },
    ]);
    expect(
      (
        (await agentSettingsView(ctx)).find((a) => a.agent === "DELIVERY_PAYOUTS")!
          .settings as Record<string, unknown>
      ).agreedCommissionPercent,
    ).toBe(30);
    const run = await getRun(ctx, (await runAgentNow(ctx, "DELIVERY_PAYOUTS")).runId);
    expect(run.findings[0].params.amount).toBe("79.58");
    // Without the platform's rate, the general 30 % claims no commission.
    await updateAgentSettings(ctx, "DELIVERY_PAYOUTS", { settings: { connectorRates: [] } });
    const general = await getRun(ctx, (await runAgentNow(ctx, "DELIVERY_PAYOUTS")).runId);
    expect(general.findings[0].params.amount).toBe("69.58");
    await expect(
      updateAgentSettings(ctx, "DELIVERY_PAYOUTS", {
        settings: { connectorRates: [{ platform: "Nope", agreedCommissionPercent: 10 }] },
      }),
    ).rejects.toThrow();
  });
});
