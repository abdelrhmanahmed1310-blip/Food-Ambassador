import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsvRecords } from "@/lib/csv";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { importRecipes, RECIPE_TEMPLATE } from "@/modules/recipes/recipe-import";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { importMenu } from "./import";
import { itemCode, readMenuPhoto } from "./photo";

/** A printed menu from a photo, into the menu upload file (ADR-282). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let reply = "";
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 100 },
      content: [{ type: "text", text: reply, citations: null }],
    } as BetaMessage;
  },
};
const PHOTO = {
  name: "menu.png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
};

beforeAll(async () => {
  ({ ctx } = await createTenant("menu-photo"));
  setTestAssistantClient(fake);
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  for (const [sku, name, unit] of [
    ["TOMATO", "Tomato", "kg"],
    ["OIL", "Oil", "l"],
    ["PASTA", "Pasta", "kg"],
    ["WATER-330", "Water 330 ml", "each"],
  ])
    await createProduct(ctx, { sku, nameEn: name, type: "RAW_MATERIAL", baseUomId: units[unit] });
  expect((await importRecipes(ctx, RECIPE_TEMPLATE)).ok).toBe(true);
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("a printed menu from a photo (ADR-282)", () => {
  it("makes unique item codes from names", () => {
    const taken = new Set(["PASTA"]);
    expect(itemCode("Pasta", taken)).toBe("PASTA-2");
    expect(itemCode("Grilled chicken (large)", taken)).toBe("GRILLED-CHICKEN");
    expect(itemCode("شاي", taken)).toBe("ITEM");
  });

  it("writes the menu file with dishes and products matched, and adds nothing", async () => {
    reply = JSON.stringify({
      items: [
        {
          category: "Mains",
          name: "Pasta Pomodoro",
          nameAr: "باستا بومودورو",
          price: "45",
          takeawayPrice: null,
          deliveryPrice: "49",
        },
        {
          category: "Drinks",
          name: "Water 330 ml",
          nameAr: null,
          price: "٣",
          takeawayPrice: null,
          deliveryPrice: null,
        },
        {
          category: "Desserts",
          name: "Kunafa",
          nameAr: "كنافة",
          price: "18.5",
          takeawayPrice: null,
          deliveryPrice: null,
        },
        {
          category: "Desserts",
          name: "Mystery",
          nameAr: null,
          price: null,
          takeawayPrice: null,
          deliveryPrice: null,
        },
      ],
    });
    const r = await readMenuPhoto(ctx, PHOTO);
    expect(r).toMatchObject({ read: 3, matched: 2 });
    const rows = parseCsvRecords(r.csv.replace(/^\uFEFF/, "")).records;
    expect(
      rows.map((x) => [
        x.item_code,
        x.recipe_code,
        x.sku,
        x.price_dine_in,
        x.price_takeaway,
        x.price_delivery,
      ]),
    ).toEqual([
      ["PASTA-POMODORO", "PASTA1", "", "45", "45", "49"],
      ["WATER-330-ML", "", "WATER-330", "3", "3", "3"],
      ["KUNAFA", "", "", "18.5", "18.5", "18.5"],
    ]);
    expect(await getDb().menuItem.count({ where: { organizationId: ctx.organizationId } })).toBe(0);
    // Uploaded as it is, the unmatched item is flagged; completed, the file imports.
    const first = await importMenu(ctx, r.csv);
    expect(first.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [3, "recipe_code", "chooseRecipeOrProduct"],
    ]);
    const done = r.csv.replace(/\r\nKUNAFA,[^\r]*/, "");
    expect(await importMenu(ctx, done)).toMatchObject({ ok: true, items: 2 });
  });

  it("is for people who manage the menu", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(readMenuPhoto(cashier, PHOTO), "FORBIDDEN");
  });
});
