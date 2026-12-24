import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { supplierCompliance } from "./compliance";
import {
  confirmIntake,
  discardIntake,
  expireIntakes,
  getIntake,
  readSupplierDocumentIntake,
} from "./intake";
import { createSupplier } from "./suppliers";

/** Supplier certificates and lab reports read from a photo, confirmed by a person (ADR-305). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let supplierId: string;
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
      usage: { input_tokens: 1200, output_tokens: 250 },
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
  name: "halal.png",
  bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]),
};
const f = (value: unknown, confidence = "HIGH") => ({ value, confidence });
const halal = (over: Record<string, unknown> = {}) => ({
  documentType: f("HALAL_CERTIFICATE"),
  title: f("Halal Certificate"),
  number: f("HC-2027-0042"),
  issuer: f("Example Halal Body"),
  holderName: f("Green Farm Trading Co."),
  issuedOn: f("2026-06-01"),
  expiresOn: f("2027-05-31"),
  scope: f("Fresh poultry"),
  labTests: [],
  ...over,
});

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("intake"));
  setTestAssistantClient(fake);
  supplierId = (await createSupplier(ctx, { code: "FARM", name: "Green Farm" })).id;
});
afterAll(() => setTestAssistantClient(null));

describe("supplier document intake (ADR-305)", () => {
  it("needs the assistant on and supplier access, and sends nothing before", async () => {
    await expectRule(readSupplierDocumentIntake(ctx, supplierId, PHOTO), "ASSISTANT_NOT_CONNECTED");
    const cashier = await addMember(ctx, "cashier");
    await expectRule(readSupplierDocumentIntake(cashier.ctx, supplierId, PHOTO), "FORBIDDEN");
    expect(calls).toHaveLength(0);
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
  });

  it("reads a certificate into a review; nothing is saved until confirmed, as corrected", async () => {
    replies = [json(halal({ expiresOn: f("2027-05-31", "LOW") }))];
    const { id } = await readSupplierDocumentIntake(ctx, supplierId, PHOTO);
    expect(JSON.stringify(calls.at(-1)!.system)).toContain(
      "Do not judge whether the document is genuine",
    );
    // Nothing on the supplier yet.
    expect((await supplierCompliance(ctx, supplierId)).documents).toHaveLength(0);
    const review = await getIntake(ctx, supplierId, id);
    expect(review.warnings).toEqual(["LOW_CONFIDENCE"]);
    expect(review.defaults).toMatchObject({
      type: "HALAL_CERTIFICATE",
      number: "HC-2027-0042",
      expiresOn: "2027-05-31",
      note: "Issuer: Example Halal Body; Scope: Fresh poultry",
    });
    // The person corrects the expiry they checked on the paper.
    const doc = await confirmIntake(ctx, supplierId, id, {
      ...review.defaults,
      expiresOn: "2027-06-30",
      requiredToBuy: "on",
    });
    const docs = (await supplierCompliance(ctx, supplierId)).documents;
    expect(docs).toHaveLength(1);
    expect(docs[0].expiresOn).toBe("2027-06-30");
    const files = await getDb().attachment.findMany({
      where: {
        organizationId: ctx.organizationId,
        entityType: "SUPPLIER_DOCUMENT",
        entityId: doc.id,
      },
    });
    expect(files).toHaveLength(1);
    const kept = await getDb().documentIntake.findUniqueOrThrow({ where: { id } });
    expect(kept).toMatchObject({ status: "CONFIRMED", documentId: doc.id, content: null });
    await expectRule(confirmIntake(ctx, supplierId, id, review.defaults), "INTAKE_DECIDED");
  });

  it("warns when the holder differs or it is expired; a lab report keeps its results as printed", async () => {
    replies = [
      json(
        halal({
          documentType: f("LAB_REPORT"),
          number: f(null),
          holderName: f("Another Supplier LLC"),
          expiresOn: f("2020-01-01"),
          labTests: [
            {
              parameter: "Salmonella",
              result: "Not detected",
              unit: "/25g",
              limit: "Absent",
              outcome: "Pass",
            },
          ],
        }),
      ),
    ];
    const { id } = await readSupplierDocumentIntake(ctx, supplierId, PHOTO);
    const review = await getIntake(ctx, supplierId, id);
    expect(review.warnings).toEqual(["EXPIRED", "HOLDER_DIFFERS"]);
    expect(review.defaults.note).toContain("Salmonella: Not detected /25g (limit Absent) — Pass");
    await discardIntake(ctx, supplierId, id);
    expect((await getDb().documentIntake.findUniqueOrThrow({ where: { id } })).content).toBeNull();
    expect((await supplierCompliance(ctx, supplierId)).documents).toHaveLength(1);
  });

  it("an unreadable reply keeps nothing; an unconfirmed read loses its file after two days", async () => {
    replies = [json({ nonsense: true })];
    await expectRule(readSupplierDocumentIntake(ctx, supplierId, PHOTO), "INTAKE_UNREADABLE");
    replies = [json(halal())];
    const { id } = await readSupplierDocumentIntake(ctx, supplierId, PHOTO);
    await expireIntakes(new Date(Date.now() + 49 * 3_600_000));
    expect(await getDb().documentIntake.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "EXPIRED",
      content: null,
    });
  });
});
