import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { listAttachments } from "@/modules/attachments/service";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { countSheet, importCountSheet, readCountPhoto } from "./count-import";
import { createCount, getCount, submitCount } from "./counts";
import { postOpeningBalance } from "./operations";

/** Filling a stock count from its sheet or a photo of it (ADR-276). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let units: Record<string, string>;
let wh: string;
let countId: string;

const HEAD = [
  "sku",
  "product",
  "lot_code",
  "expires_on",
  "location_code",
  "unit",
  "counted_quantity",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const counted = async (id = countId) =>
  Object.fromEntries(
    (await getCount(ctx, id)).lines.map((l) => [
      l.product.sku + (l.lot ? `/${l.lot.lotCode}` : ""),
      l.countedQuantity?.toFixed() ?? null,
    ]),
  );

const calls: MessageCreateParamsNonStreaming[] = [];
let replies: Array<Partial<BetaMessage>> = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const next = replies.shift();
    if (!next) throw new Error("no reply scripted");
    return {
      id: `msg_${calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 800, output_tokens: 200 },
      content: [],
      ...next,
    } as BetaMessage;
  },
};
const json = (value: unknown): Partial<BetaMessage> => ({
  content: [
    { type: "text", text: JSON.stringify(value), citations: null },
  ] as BetaMessage["content"],
});
const PHOTO = {
  name: "sheet.jpg",
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
};

beforeAll(async () => {
  ({ ctx } = await createTenant("count-import"));
  setTestAssistantClient(fake);
  units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  wh = (await createWarehouse(ctx, { branchId, code: "ST", name: "Store", type: "MAIN" })).id;
  const product = async (sku: string, nameEn: string, unit: string, lots = false) =>
    (
      await createProduct(ctx, {
        sku,
        nameEn,
        type: "RAW_MATERIAL",
        baseUomId: units[unit],
        ...(lots ? { lotTracking: "LOT" } : {}),
      })
    ).id;
  const rice = await product("RICE", "Basmati rice", "kg");
  const oil = await product("OIL", "Olive oil", "l");
  const milk = await product("MILK", "Fresh milk", "l", true);
  await product("SALT", "Sea salt", "kg");
  for (const [productId, quantity, lotCode] of [
    [rice, "10", undefined],
    [oil, "5", undefined],
    [milk, "4", "M1"],
    [milk, "6", "M2"],
  ] as const)
    await postOpeningBalance(ctx, {
      warehouseId: wh,
      productId,
      quantity,
      uomId: productId === rice ? units.kg : units.l,
      unitCost: "2",
      ...(lotCode ? { lotCode } : {}),
    });
  countId = (await createCount(ctx, { warehouseId: wh })).id;
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("the count sheet (ADR-276)", () => {
  it("lists the count's lines, without the system quantities", async () => {
    const sheet = await countSheet(ctx, countId);
    const csv = sheet.csv;
    expect(csv).toContain("sku,product,lot_code,expires_on,location_code,unit,counted_quantity");
    expect(csv).toContain("MILK,Fresh milk,M1,,,l,");
    expect(sheet.csv.split("\n").filter(Boolean)).toHaveLength(5);
  });

  it("fills the counted quantities: rows add up, units convert, new items are added", async () => {
    const r = await importCountSheet(
      ctx,
      countId,
      file(
        ["RICE", "", "", "", "", "kg", "6"],
        ["rice", "", "", "", "", "g", "3500"],
        ["MILK", "", "M1", "", "", "", "4"],
        ["MILK", "", "M2", "", "", "", ""],
        ["SALT", "", "", "", "", "", "2"],
      ),
    );
    expect(r).toMatchObject({ ok: true, counted: 3, added: 1 });
    expect(await counted()).toEqual({
      RICE: "9.5",
      OIL: null,
      "MILK/M1": "4",
      "MILK/M2": null,
      SALT: "2",
    });
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const before = await counted();
    const r = await importCountSheet(
      ctx,
      countId,
      file(
        ["OIL", "", "", "", "", "", "3"],
        ["NOPE", "", "", "", "", "", "1"],
        ["MILK", "", "", "", "", "", "1"],
        ["RICE", "", "", "", "", "", "-1"],
        ["OIL", "", "", "", "", "zz", "1"],
        ["MILK", "", "M9", "2027-01-01", "", "", "2"],
        ["RICE", "", "L1", "", "", "", "1"],
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [4, "counted_quantity", "invalidDecimal"],
    ]);
    const r2 = await importCountSheet(
      ctx,
      countId,
      file(
        ["OIL", "", "", "", "", "", "3"],
        ["NOPE", "", "", "", "", "", "1"],
        ["MILK", "", "", "", "", "", "1"],
        ["OIL", "", "", "", "", "zz", "1"],
        ["MILK", "", "M9", "2027-01-01", "", "", "2"],
        ["RICE", "", "L1", "", "", "", "1"],
      ),
    );
    expect(r2.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "sku", "unknownSku"],
      [3, "lot_code", "countLineAmbiguous"],
      [4, "unit", "unknownUnit"],
      [6, "lot_code", "PRODUCT_NOT_LOT_TRACKED"],
    ]);
    expect(await counted()).toEqual(before);
    // The new lot M9 of row 5 was not kept either.
    expect(
      await getDb().inventoryLot.count({
        where: { organizationId: ctx.organizationId, lotCode: "M9" },
      }),
    ).toBe(0);
  });
});

describe("a photo of the filled sheet (ADR-276)", () => {
  it("needs the assistant switched on", async () => {
    await expectAppError(readCountPhoto(ctx, countId, PHOTO), "BUSINESS_RULE_VIOLATION");
    expect(calls).toHaveLength(0);
  });

  it("fills what it can match, by SKU or name, and lists the rest", async () => {
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
    const row = (over: Record<string, string | null>) => ({
      sku: null,
      product: null,
      lotCode: null,
      locationCode: null,
      unit: null,
      quantity: null,
      ...over,
    });
    replies = [
      json({
        rows: [
          row({ product: "olive oil", quantity: "4.5", unit: "l" }),
          row({ sku: "MILK", lotCode: "M2", quantity: "٦" }),
          row({ product: "Saffron", quantity: "1" }),
          row({ sku: "RICE", quantity: "illegible" }),
        ],
      }),
    ];
    const r = await readCountPhoto(ctx, countId, PHOTO);
    expect(r).toMatchObject({ read: 3, counted: 2, added: 0 });
    expect(r.notMatched).toEqual([{ text: "Saffron", quantity: "1", reason: "unknownSku" }]);
    expect(JSON.stringify(calls.at(-1)!.messages)).toContain('"media_type":"image/jpeg"');
    const now = await counted();
    expect(now.OIL).toBe("4.5");
    expect(now["MILK/M2"]).toBe("6");
    expect(now.RICE).toBe("9.5");
    const files = await listAttachments(ctx, "STOCK_COUNT", countId);
    expect(files.items).toHaveLength(1);
  });

  it("only on an open count, by people who count", async () => {
    // Someone who may not count in this warehouse does not see it.
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(readCountPhoto(cashier, countId, PHOTO), "NOT_FOUND");
    await expectAppError(
      importCountSheet(cashier, countId, file(["OIL", "", "", "", "", "", "1"])),
      "NOT_FOUND",
    );
    await importCountSheet(ctx, countId, file(["RICE", "", "", "", "", "", "10"]));
    await importCountSheet(ctx, countId, file(["MILK", "", "M1", "", "", "", "4"]));
    await submitCount(ctx, countId);
    await expectAppError(
      importCountSheet(ctx, countId, file(["OIL", "", "", "", "", "", "1"])),
      "BUSINESS_RULE_VIOLATION",
    );
  });
});
