import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsvRecords, toCsv } from "@/lib/csv";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { importTemperatureLog, logRows, readTemperatureLogPhoto } from "./log-import";
import { createCheckpoint } from "./service";

/** Temperature logs by upload and from a photo (ADR-281). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let riyadh: string;
const HEAD = [
  "branch_code",
  "checkpoint_code",
  "date",
  "time",
  "value_celsius",
  "corrective_note",
  "note",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const day = (offset: number) => {
  const d = new Date(`${businessDate("Asia/Riyadh")}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

let replies: Array<Partial<BetaMessage>> = [];
const fake: AssistantClient = {
  async check() {},
  async create(params: MessageCreateParamsNonStreaming) {
    const next = replies.shift();
    if (!next) throw new Error("no reply scripted");
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 500, output_tokens: 100 },
      content: [],
      ...next,
    } as BetaMessage;
  },
};

beforeAll(async () => {
  ({ ctx } = await createTenant("temperature-log"));
  setTestAssistantClient(fake);
  riyadh = (
    await createBranch(ctx, {
      code: "RYD",
      name: "Riyadh",
      type: "RESTAURANT",
      timeZone: "Asia/Riyadh",
    })
  ).id;
  await createCheckpoint(ctx, {
    branchId: riyadh,
    code: "FR-01",
    name: "Walk-in chiller",
    kind: "FRIDGE",
    minCelsius: "0",
    maxCelsius: "5",
  });
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("temperature log upload (ADR-281)", () => {
  it("records readings at the time they were taken, out of range with a non-conformance", async () => {
    const r = await importTemperatureLog(
      ctx,
      file(
        ["RYD", "fr-01", day(-2), "08:00", "3.5", "", "AB"],
        ["RYD", "FR-01", day(-2), "16:00", "7.2", "Door closed, rechecked 3.9", ""],
      ),
    );
    expect(r).toMatchObject({ ok: true, imported: 2 });
    const records = await getDb().foodSafetyRecord.findMany({
      where: { organizationId: ctx.organizationId },
      orderBy: { recordedAt: "asc" },
    });
    expect(
      records.map((x) => [x.valueCelsius?.toFixed(), x.inSpec, x.nonConformanceId !== null]),
    ).toEqual([
      ["3.5", true, false],
      ["7.2", false, true],
    ]);
    // 08:00 in Riyadh (UTC+3) is 05:00 UTC.
    expect(records[0].recordedAt.toISOString()).toBe(`${day(-2)}T05:00:00.000Z`);
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const before = await getDb().foodSafetyRecord.count({
      where: { organizationId: ctx.organizationId },
    });
    const r = await importTemperatureLog(
      ctx,
      file(
        ["RYD", "FR-01", day(-1), "08:00", "2", "", ""],
        ["RYD", "NOPE", day(-1), "08:00", "2", "", ""],
        ["XXX", "FR-01", day(-1), "08:00", "2", "", ""],
        ["RYD", "FR-01", day(2), "08:00", "2", "", ""],
        ["RYD", "FR-01", day(-60), "08:00", "2", "", ""],
        ["RYD", "FR-01", day(-1), "25:00", "2", "", ""],
        ["RYD", "FR-01", day(-1), "09:00", "warm", "", ""],
        ["RYD", "FR-01", day(-1), "10:00", "9", "", ""],
      ),
    );
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "checkpoint_code", "unknownCheckpoint"],
      [3, "branch_code", "unknownBranch"],
      [4, "date", "logInFuture"],
      [5, "date", "logTooOld"],
      [6, "time", "invalidTime"],
      [7, "value_celsius", "invalidTemperature"],
    ]);
    const r2 = await importTemperatureLog(
      ctx,
      file(["RYD", "FR-01", day(-1), "10:00", "9", "", ""]),
    );
    expect(r2.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [1, "corrective_note", "CORRECTIVE_NOTE_REQUIRED"],
    ]);
    expect(
      await getDb().foodSafetyRecord.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(before);
  });

  it("is for people who record food safety", async () => {
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(
      importTemperatureLog(cashier, file(["RYD", "FR-01", day(-1), "08:00", "2", "", ""])),
      "FORBIDDEN",
    );
  });
});

describe("a paper temperature log from a photo (ADR-281)", () => {
  it("matches checkpoints by code or name and leaves the rest as written", () => {
    const rows = logRows(
      "RYD",
      [{ code: "FR-01", name: "Walk-in chiller" }],
      [
        {
          checkpoint: "walk-in chiller",
          date: "2026-12-15",
          time: "08:00",
          valueCelsius: "٣٫٥",
          action: null,
          note: "AB",
        },
        {
          checkpoint: "Bar fridge",
          date: "15/12",
          time: "9:00",
          valueCelsius: null,
          action: null,
          note: null,
        },
      ],
    );
    expect(rows).toEqual([
      { matched: true, cells: ["RYD", "FR-01", "2026-12-15", "08:00", "3.5", "", "AB"] },
      { matched: false, cells: ["RYD", "Bar fridge", "", "9:00", "", "", ""] },
    ]);
  });

  it("returns the upload file and records nothing", async () => {
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
    const before = await getDb().foodSafetyRecord.count({
      where: { organizationId: ctx.organizationId },
    });
    replies = [
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              rows: [
                {
                  checkpoint: "FR-01",
                  date: day(-1),
                  time: "07:30",
                  valueCelsius: "4",
                  action: null,
                  note: null,
                },
              ],
            }),
            citations: null,
          },
        ] as BetaMessage["content"],
      },
    ];
    const r = await readTemperatureLogPhoto(ctx, riyadh, {
      name: "log.jpg",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]),
    });
    expect(r).toMatchObject({ read: 1, matched: 1 });
    expect(parseCsvRecords(r.csv.replace(/^\uFEFF/, "")).records[0]).toMatchObject({
      branch_code: "RYD",
      checkpoint_code: "FR-01",
      value_celsius: "4",
    });
    expect(
      await getDb().foodSafetyRecord.count({ where: { organizationId: ctx.organizationId } }),
    ).toBe(before);
    // The file it returns uploads as it is.
    expect(await importTemperatureLog(ctx, r.csv)).toMatchObject({ ok: true, imported: 1 });
  });
});
