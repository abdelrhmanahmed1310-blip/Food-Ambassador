import type {
  BetaMessage,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { runAgentNow, updateAgent } from "@/modules/agents/service";
import { createApiClient } from "@/modules/api/clients";
import { setTestAssistantClient, type AssistantClient } from "@/modules/assistant/client";
import {
  setAssistantEnabled,
  testAssistantConnection,
  updateAssistantSettings,
} from "@/modules/assistant/service";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { postOpeningBalance } from "@/modules/inventory/operations";
import { businessDate } from "@/modules/inventory/rules";
import { addRecipePrice, updateRecipeSettings } from "@/modules/recipes/menu";
import { activateVersion, addIngredient, createRecipe } from "@/modules/recipes/recipes";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";

/** Investigations, follow-ups and explanations over MCP (ADR-164). */

const KEY = "sk-ant-api03-test-key-not-real-0123456789abcd";
let ctx: TenantContext;
let decideKey: string;
let runId: string;

type Step = Partial<BetaMessage> | Error;
const calls: MessageCreateParamsNonStreaming[] = [];
let script: Step[] = [];
const fake: AssistantClient = {
  async check() {},
  async create(params) {
    calls.push(JSON.parse(JSON.stringify(params)));
    const next = script.shift();
    if (!next) throw new Error("script ran out");
    if (next instanceof Error) throw next;
    return {
      id: `msg_${calls.length}`,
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
const say = (value: unknown): Step => ({
  content: [
    {
      type: "text",
      text: typeof value === "string" ? value : JSON.stringify(value),
      citations: null,
    },
  ] as BetaMessage["content"],
});
const both = (en: string, ar: string) => ({ en, ar });
const ANSWER = {
  summary: both("Salad costs 40 % of its price.", "تكلفة السلطة 40 % من سعرها."),
  causes: [both("Tomato prices rose.", "ارتفعت أسعار الطماطم.")],
  nextStep: {
    kind: "CHECK",
    title: both("Check the salad recipe", "راجع وصفة السلطة"),
    body: both("Look at the tomato quantity.", "انظر إلى كمية الطماطم."),
  },
};

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${decideKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const body = (await res.json()) as {
    result: {
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
      content: Array<{ text: string }>;
    };
  };
  return body.result;
};

beforeAll(async () => {
  ({ ctx } = await createTenant("mcp-claude"));
  setTestAssistantClient(fake);
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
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
  // Run while the assistant is still off: no explanation call.
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  runId = (await runAgentNow(ctx, "MENU_MARGIN")).runId;
  decideKey = (
    await createApiClient(ctx, { name: "Agent (decide)", scopes: ["mcp:read", "mcp:decide"] })
  ).key;
});

afterAll(async () => {
  setTestAssistantClient(null);
  await getDb().$disconnect();
});

describe("Claude over MCP (ADR-164)", () => {
  it("investigates a finding, reuses it, and adds its next step to the inbox", async () => {
    const run = (await call("get_agent_run", { runId })).structuredContent as {
      findings: Array<{ index: number; investigation: unknown }>;
    };
    expect(run.findings.length).toBeGreaterThan(0);
    expect(run.findings[0]).toMatchObject({ index: 0, investigation: null });

    const off = await call("investigate_agent_finding", { runId, findingIndex: 0 });
    expect([off.isError, off.content[0].text]).toEqual([true, "The assistant is not switched on"]);
    await updateAssistantSettings(ctx, {
      apiKey: KEY,
      model: "claude-opus-5-5",
      dailyQuestionLimit: "50",
    });
    await testAssistantConnection(ctx);
    await setAssistantEnabled(ctx, true);

    for (const bad of [{ runId }, { runId, findingIndex: -1 }, { runId, findingIndex: 0, x: 1 }]) {
      const r = await call("investigate_agent_finding", bad);
      expect([r.isError, r.content[0].text]).toEqual([true, "Invalid input."]);
    }
    const missing = await call("investigate_agent_finding", { runId, findingIndex: 99 });
    expect(missing.content[0].text).toBe("Not permitted for this person, or not found.");

    script = [say(ANSWER)];
    const made = (await call("investigate_agent_finding", { runId, findingIndex: 0 }))
      .structuredContent as { id: string; reused: boolean; status: string; result: unknown };
    expect(made).toMatchObject({ reused: false, status: "OK", result: ANSWER });
    expect(calls).toHaveLength(1);

    // Already investigated: returned as it is, without asking Claude.
    const reused = (await call("investigate_agent_finding", { runId, findingIndex: 0 }))
      .structuredContent as { id: string; reused: boolean };
    expect([reused.reused, reused.id, calls.length]).toEqual([true, made.id, 1]);

    script = [say("not json")];
    const again = (await call("investigate_agent_finding", { runId, findingIndex: 0, again: true }))
      .structuredContent as { id: string; reused: boolean; status: string };
    expect([again.reused, again.status, calls.length]).toEqual([false, "FAILED", 2]);
    const shown = (await call("get_agent_run", { runId })).structuredContent as {
      findings: Array<{ investigation: { id: string } | null }>;
    };
    expect(shown.findings[0].investigation?.id).toBe(again.id);

    const failed = await call("follow_up_from_investigation", { investigationId: again.id });
    expect(failed.content[0].text).toBe("This investigation has no next step");
    const follow = (await call("follow_up_from_investigation", { investigationId: made.id }))
      .structuredContent as { proposalId: string };
    const twice = (await call("follow_up_from_investigation", { investigationId: made.id }))
      .structuredContent as { proposalId: string };
    expect(twice.proposalId).toBe(follow.proposalId);
    const inbox = (await call("list_agent_proposals")).structuredContent as {
      proposals: Array<{ id: string; kind: string; title: string }>;
    };
    expect(inbox.proposals.find((p) => p.id === follow.proposalId)).toMatchObject({
      kind: "FOLLOW_UP",
      title: "Check the salad recipe",
    });
    const audit = await getDb().auditEvent.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        action: "agent.follow_up_created",
        entityId: follow.proposalId,
      },
    });
    expect(audit.requestId?.startsWith("mcp:")).toBe(true);
  });

  it("explains a run again, and says why when it could not", async () => {
    script = [say({ en: "Salad is above its food cost target.", ar: "السلطة فوق هدف التكلفة." })];
    const ok = await call("explain_agent_run", { runId });
    expect(ok.structuredContent).toEqual({
      explained: true,
      explanation: { en: "Salad is above its food cost target.", ar: "السلطة فوق هدف التكلفة." },
      error: null,
    });
    script = [say("not json")];
    const bad = (await call("explain_agent_run", { runId })).structuredContent as {
      explained: boolean;
      error: string;
    };
    expect(bad).toEqual({ explained: false, explanation: null, error: expect.any(String) });
    const invalid = await call("explain_agent_run", { runId: "x" });
    expect([invalid.isError, invalid.content[0].text]).toEqual([true, "Invalid input."]);
  });
});
