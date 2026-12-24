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
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { aiDraftFor, canDraftWithAi, draftHaccpPlan, draftSop } from "./ai-drafts";
import { approveFsDocument, getFsDocument } from "./documents";
import { getHaccpPlan } from "./haccp";

/** AI drafts of SOPs and HACCP plans (ADR-304). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let cairo: string;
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
      usage: { input_tokens: 900, output_tokens: 700 },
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

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("ai-drafts"));
  setTestAssistantClient(fake);
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
});
afterAll(() => setTestAssistantClient(null));

describe("AI drafts (ADR-304)", () => {
  it("needs the assistant on, and sends nothing out before", async () => {
    expect(await canDraftWithAi(ctx)).toBe(false);
    await expectRule(
      draftSop(ctx, { topic: "Cleaning the slicer", code: "SOP-01" }),
      "ASSISTANT_NOT_CONNECTED",
    );
    expect(calls).toHaveLength(0);
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);
    expect(await canDraftWithAi(ctx)).toBe(true);
  });

  it("drafts an SOP into a document draft that someone else approves", async () => {
    replies = [
      json({
        title: "Cleaning and sanitising the meat slicer",
        purpose: "Prevent cross-contamination from the slicer.",
        scope: "All slicers in the kitchen.",
        responsibilities: ["Kitchen staff clean after each use", "Shift lead checks"],
        materials: ["Detergent", "Sanitiser at [to be set] concentration"],
        steps: ["Switch off and unplug", "Remove the blade guard", "Wash, rinse, sanitise"],
        monitoring: ["Shift lead checks the slicer before service"],
        correctiveActions: ["Re-clean if residue is found"],
        records: ["Cleaning log"],
        verifyPoints: ["Sanitiser concentration and contact time from the label and local rules"],
      }),
    ];
    const doc = await draftSop(ctx, {
      topic: "Cleaning the meat slicer",
      code: "sop-slicer",
      branchId: cairo,
      language: "en",
    });
    // The request carried the safety rules and asked for JSON.
    const sent = calls.at(-1)!;
    expect(JSON.stringify(sent.system)).toContain("Never state a regulation");
    expect(sent.output_config?.format).toMatchObject({ type: "json_schema" });
    const view = await getFsDocument(ctx, doc.id);
    expect(view.document.code).toBe("SOP-SLICER");
    expect(view.document.title).toBe("Cleaning and sanitising the meat slicer");
    const content = view.draft!.content;
    expect(content.startsWith("AI draft")).toBe(true);
    expect(content).toContain("1. Switch off and unplug");
    expect(content).toContain("Points to verify before approval");
    const draft = await aiDraftFor(ctx, "SOP", doc.id);
    expect(draft).toMatchObject({ model: "claude-opus-5-5", request: "Cleaning the meat slicer" });
    // Nothing approves itself: the author cannot approve it.
    await expect(
      approveFsDocument(ctx, doc.id, { effectiveFrom: "2027-01-01", reviewDueOn: "2028-01-01" }),
    ).rejects.toThrow();
    const usage = await getDb().usageDaily.findMany({
      where: { organizationId: ctx.organizationId, metric: "ai.output_tokens" },
    });
    expect(usage.length).toBeGreaterThan(0);
  });

  it("checks the code and access before spending anything", async () => {
    const before = calls.length;
    await expectRule(draftSop(ctx, { topic: "Again", code: "SOP-SLICER" }), "codeTaken");
    const lead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
    await expectRule(draftSop(lead.ctx, { topic: "Org-wide", code: "SOP-02" }), "FORBIDDEN");
    expect(calls.length).toBe(before);
  });

  it("drafts a HACCP outline: steps and hazards, no control points", async () => {
    replies = [
      json({
        scope: "Grilled chicken sandwich, from receipt to service.",
        intendedUse: "Eaten hot by the general public.",
        steps: [
          { name: "Receiving", description: "Chilled chicken received" },
          { name: "Cooking", description: "Grilled" },
        ],
        hazards: [
          {
            step: 1,
            type: "BIOLOGICAL",
            description: "Growth of pathogens if received warm",
            likelihood: 3,
            severity: 4,
            controlMeasures: "Check temperature on receipt",
          },
          {
            step: 2,
            type: "BIOLOGICAL",
            description: "Survival of pathogens if undercooked",
            likelihood: 9,
            severity: 5,
            controlMeasures: "Cook to a core temperature [to be set]",
          },
          {
            step: 7,
            type: "PHYSICAL",
            description: "Points to no step",
            likelihood: 1,
            severity: 1,
            controlMeasures: "",
          },
        ],
        verifyPoints: ["Core cooking temperature and time per local rules"],
      }),
    ];
    const plan = await draftHaccpPlan(ctx, {
      code: "HP-CHICKEN",
      name: "Grilled chicken sandwich",
      description: "Chilled chicken breast, grilled to order",
      language: "en",
    });
    const p = await getHaccpPlan(ctx, plan.id);
    expect(p.plan.status).toBe("DRAFT");
    expect(p.steps.map((s) => s.name)).toEqual(["Receiving", "Cooking"]);
    const hazards = p.steps.flatMap((s) => s.hazards);
    // The hazard that pointed to no step is dropped; scores held to 1-5.
    expect(hazards).toHaveLength(2);
    expect(hazards.find((h) => h.description.startsWith("Survival"))!.likelihood).toBe(5);
    // Left to the HACCP team: no significance or decision-tree answers, no control points.
    expect(
      hazards.every(
        (h) =>
          !h.significant && !h.controlPoint && [h.q1, h.q2, h.q3, h.q4].every((q) => q === null),
      ),
    ).toBe(true);
    expect((await aiDraftFor(ctx, "HACCP_PLAN", plan.id))!.verifyPoints).toEqual([
      "Core cooking temperature and time per local rules",
    ]);
  });

  it("a reply that can't be read creates nothing", async () => {
    replies = [json({ nonsense: true })];
    await expectRule(
      draftSop(ctx, { topic: "Hand washing", code: "SOP-HANDS" }),
      "AI_DRAFT_FAILED",
    );
    expect(
      await getDb().fsDocument.count({
        where: { organizationId: ctx.organizationId, code: "SOP-HANDS" },
      }),
    ).toBe(0);
  });
});
