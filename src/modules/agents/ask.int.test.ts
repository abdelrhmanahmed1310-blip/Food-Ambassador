import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  askAssistant,
  getConversation,
  listConversations,
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, updateAgent } from "./service";

/** "Ask your agents" with a scripted stand-in for Claude (ADR-189). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let runId: string;

type Step = (params: MessageCreateParamsNonStreaming) => Partial<BetaMessage>;
const calls: MessageCreateParamsNonStreaming[] = [];
let script: Step[] = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const step = script.shift();
    if (!step) throw new Error("script ran out");
    return {
      id: `msg_${calls.length}`,
      type: "message",
      role: "assistant",
      model: params.model,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20 },
      ...step(params),
    } as BetaMessage;
  },
};
const say =
  (text: string): Step =>
  () => ({
    stop_reason: "end_turn",
    content: [{ type: "text", text, citations: null }] as BetaMessage["content"],
  });
const use =
  (...blocks: Array<{ id: string; name: string; input: object }>): Step =>
  () => ({
    stop_reason: "tool_use",
    content: blocks.map((b) => ({ type: "tool_use", ...b })) as unknown as BetaMessage["content"],
  });
/** The tool results sent with request i. */
const resultsOf = (i: number) =>
  (
    calls[i].messages.at(-1)!.content as Array<{
      type: string;
      content: string;
      is_error?: boolean;
    }>
  ).filter((b) => b.type === "tool_result");
const systemText = (i: number) => (calls[i].system as Array<{ text: string }>)[0].text;
const toolNames = (i: number) => (calls[i].tools ?? []).map((t) => (t as { name: string }).name);

beforeAll(async () => {
  ({ ctx } = await createTenant("ask-agents", { baseCurrency: "SAR", timeZone: "Asia/Riyadh" }));
  setTestAssistantClient(fake);
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
      findings: [{ severity: "CRITICAL", code: "EXPIRED_STOCK", params: { sku: "MILK" } }],
    },
  });
  runId = run.id;
  const p = await db.agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind: "RAISE_NC",
      title: "Expired milk at Jeddah",
      branchId,
    },
  });
  await decideProposal(ctx, p.id, { decision: "REJECT", reason: "ALREADY_DONE" });
  await updateAssistantSettings(ctx, {
    apiKey: KEY,
    model: "claude-opus-5-5",
    dailyQuestionLimit: "50",
  });
  await testAssistantConnection(ctx);
  await setAssistantEnabled(ctx, true);
}, 120_000);

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("ask your agents (ADR-189)", () => {
  it("answers from the agents' records with read-only agent tools, in its own conversations", async () => {
    calls.length = 0;
    script = [
      use({ id: "a1", name: "agents_overview", input: {} }),
      use({ id: "a2", name: "agent_activity", input: { event: "REJECTED" } }),
      use({ id: "a3", name: "agent_run", input: { runId } }),
      say("The food safety agent proposed one non-conformance; you rejected it as already done."),
    ];
    const r = await askAssistant(
      ctx,
      { question: "What did the agents do this week?", mode: "AGENTS" },
      { locale: "ar" },
    );
    expect([r.mode, r.failed]).toEqual(["AGENTS", false]);
    expect(systemText(0)).toContain("about the automated agents");
    expect(systemText(0)).toContain("Modern Standard Arabic");
    expect(toolNames(0)).toEqual([
      "agents_briefing",
      "agents_overview",
      "agent_activity",
      "agent_run",
      "agent_proposals",
      "agent_performance",
    ]);
    expect(r.toolCalls.map((c) => [c.name, c.ok])).toEqual([
      ["agents_overview", true],
      ["agent_activity", true],
      ["agent_run", true],
    ]);
    const overview = JSON.parse(resultsOf(1)[0].content);
    expect(overview.agents.find((a: { kind: string }) => a.kind === "FOOD_SAFETY")).toMatchObject({
      enabled: true,
      autonomy: "SUGGEST",
    });
    // People are "you" or "a person", never named.
    const activity = JSON.parse(resultsOf(2)[0].content);
    expect(activity.events).toEqual([
      expect.objectContaining({
        agent: "FOOD_SAFETY",
        event: "REJECTED",
        title: "Expired milk at Jeddah",
        by: "you",
        reason: "ALREADY_DONE",
      }),
    ]);
    const run = JSON.parse(resultsOf(3)[0].content);
    expect(run.findings).toEqual([
      { severity: "CRITICAL", code: "EXPIRED_STOCK", params: { sku: "MILK" } },
    ]);
    expect(run.proposals).toEqual([
      expect.objectContaining({ kind: "RAISE_NC", status: "REJECTED" }),
    ]);
    expect(r.sources.map((s) => s.href)).toEqual(
      expect.arrayContaining(["/agents/overview", `/agents/runs/${runId}`]),
    );
    // Agent conversations are listed apart from the others, and stay in their mode.
    expect((await listConversations(ctx, "AGENTS")).conversations.map((c) => c.id)).toEqual([
      r.conversationId,
    ]);
    expect((await listConversations(ctx, "BUSINESS")).conversations).toEqual([]);
    expect((await getConversation(ctx, r.conversationId)).mode).toBe("AGENTS");
    script = [say("Nothing is waiting.")];
    await askAssistant(ctx, {
      conversationId: r.conversationId,
      question: "Anything waiting?",
      mode: "BUSINESS",
    });
    expect(systemText(4)).toContain("about the automated agents");
  });

  it("returns only what the person may see, and needs the assistant", async () => {
    // Finance sees the invoice matching agent, not food safety's runs or proposals.
    const finance = (await addMember(ctx, "finance", {}, "ask-finance")).ctx;
    calls.length = 0;
    script = [
      use(
        { id: "b1", name: "agent_activity", input: {} },
        { id: "b2", name: "agent_run", input: { runId } },
      ),
      say("Nothing from the agents you can see; the food safety run is outside your access."),
    ];
    const r = await askAssistant(finance, { question: "What did agents do?", mode: "AGENTS" });
    expect(r.toolCalls.map((c) => [c.name, c.ok])).toEqual([
      ["agent_activity", true],
      ["agent_run", false],
    ]);
    expect(JSON.parse(resultsOf(1)[0].content).events).toEqual([]);
    expect(resultsOf(1)[1]).toMatchObject({
      is_error: true,
      content: "Not permitted for this person, or not found.",
    });
    // An analyst has no assistant at all.
    const analyst = (await addMember(ctx, "analyst", {}, "ask-analyst")).ctx;
    await expectAppError(
      askAssistant(analyst, { question: "Agents?", mode: "AGENTS" }),
      "FORBIDDEN",
    );
  });
});
