import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { raiseNonConformance } from "@/modules/foodsafety/nonconformances";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { setTestAssistantClient, type AssistantClient } from "./client";
import {
  askAssistant,
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "./service";
import { suggestedPrompts } from "./suggestions";

/** The assistant in context: page, roles and branch; suggested questions (ADR-306). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let cairo: string;
const calls: MessageCreateParamsNonStreaming[] = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    return {
      id: `msg_${calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 20 },
      content: [{ type: "text", text: "Here is what I found.", citations: null }],
    } as BetaMessage;
  },
};
const system = () => calls.at(-1)!.system as Array<{ text: string; cache_control?: unknown }>;

beforeAll(async () => {
  ({ ctx } = await createTenant("assistant-context"));
  setTestAssistantClient(fake);
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
});
afterAll(() => setTestAssistantClient(null));

describe("assistant in context (ADR-306)", () => {
  it("tells Claude the page, the person's roles and their branch, outside the cached prompt", async () => {
    const lead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
    await askAssistant(lead.ctx, { question: "What is due?" }, { from: "food-safety/haccp/abc" });
    const [cached, context] = system();
    expect(cached.cache_control).toBeTruthy();
    expect(context.cache_control).toBeUndefined();
    expect(context.text).toContain("HACCP plans");
    expect(context.text).toContain("Food Safety / Quality");
    expect(context.text).toContain("branch CAI");
    // The owner works across the organization; no page given.
    await askAssistant(ctx, { question: "Hello" });
    expect(system()[1].text).toContain("the app");
    expect(system()[1].text).toContain("across branches");
  });

  it("suggests questions from the person's own figures, and none to those who can't see them", async () => {
    await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Glass in the prep area",
      description: "Broken jar",
      severity: "CRITICAL",
    });
    const owner = await suggestedPrompts(ctx, "OVERVIEW");
    expect(owner.fromData.map((t) => t.key)).toContain("CRITICAL_NCS");
    expect(owner.fromData.length).toBeLessThanOrEqual(3);
    const cashier = await addMember(ctx, "cashier", { scopeType: "BRANCH", branchId: cairo });
    expect((await suggestedPrompts(cashier.ctx, "SALES")).fromData).toEqual([]);
  });
});
