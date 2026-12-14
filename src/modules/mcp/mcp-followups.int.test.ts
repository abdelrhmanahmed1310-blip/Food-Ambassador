import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import {
  followUpFromOutside,
  listProposals,
  proposalTemplates,
  updateAgent,
} from "@/modules/agents/service";
import { createApiClient } from "@/modules/api/clients";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";

/** Outside agents suggest next steps on agent runs (ADR-184). */

let ctx: TenantContext;
let readKey: string;
let decideKey: string;
let runId: string;

const call = async (key: string, name: string, args: Record<string, unknown>) => {
  const res = await POST(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  return (await res.json()) as {
    result?: {
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    error?: { code: number };
  };
};

beforeAll(async () => {
  ({ ctx } = await createTenant("mcp-followups"));
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  const agent = await getDb().agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "MENU_MARGIN" },
  });
  runId = (
    await getDb().agentRun.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        trigger: "MANUAL",
        status: "SUCCEEDED",
        finishedAt: new Date(),
      },
    })
  ).id;
  readKey = (await createApiClient(ctx, { name: "Read", scopes: ["mcp:read"] })).key;
  decideKey = (await createApiClient(ctx, { name: "Decide", scopes: ["mcp:read", "mcp:decide"] }))
    .key;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("outside follow-ups (ADR-184)", () => {
  const step = {
    kind: "CHECK",
    title: "Check the salad recipe",
    body: "Tomato use rose 20% in a week.",
    source: "Ops bot",
  };

  it("puts a next step in the inbox, as the key's person, audited", async () => {
    expect((await call(readKey, "propose_follow_up", { runId, ...step })).error?.code).toBe(-32602);
    const bad = await call(decideKey, "propose_follow_up", { runId, ...step, kind: "DO_IT" });
    expect([bad.result?.isError, bad.result?.content[0].text]).toEqual([true, "Invalid input."]);
    const r = await call(decideKey, "propose_follow_up", { runId, ...step });
    const proposalId = (r.result?.structuredContent as { proposalId: string }).proposalId;
    const p = (await listProposals(ctx)).items.find((x) => x.id === proposalId)!;
    expect([p.kind, p.title]).toEqual(["FOLLOW_UP", "Check the salad recipe"]);
    expect(p.detail).toMatchObject({
      outside: true,
      source: "Ops bot",
      nextStep: {
        kind: "CHECK",
        body: { en: "Tomato use rose 20% in a week.", ar: "Tomato use rose 20% in a week." },
      },
    });
    const audit = await getDb().auditEvent.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        action: "agent.follow_up_created",
        entityId: proposalId,
      },
    });
    expect(audit.requestId?.startsWith("mcp:")).toBe(true);
  });

  it("keeps to five open per run, and to runs the person may see", async () => {
    for (let i = 0; i < 4; i++)
      await call(decideKey, "propose_follow_up", { runId, ...step, title: `Step ${i}` });
    const sixth = await call(decideKey, "propose_follow_up", { runId, ...step });
    expect(sixth.result?.content[0].text).toBe(
      "At most 5 open follow-ups from outside agents per run",
    );
    const cook = (await addMember(ctx, "kitchen", {}, "followups-cook")).ctx;
    await expectAppError(followUpFromOutside(cook, runId, step), "NOT_FOUND");
  });
});

describe("proposal templates (ADR-259)", () => {
  it("lists every kind and how to suggest a follow-up, read-only", async () => {
    const r = await call(readKey, "get_proposal_templates", {});
    const t = r.result?.structuredContent as Awaited<ReturnType<typeof proposalTemplates>>;
    expect(t.run).toBeNull();
    expect(t.kinds.find((k) => k.kind === "TRANSFER")).toMatchObject({
      agents: ["WASTE_EXPIRY"],
      mayActAlone: true,
    });
    expect(t.followUp).toMatchObject({ tool: "propose_follow_up", perRun: 5 });
    expect(Object.keys(t.followUp.steps)).toEqual(["MESSAGE", "CHECK", "CHANGE"]);
    const bad = await call(readKey, "get_proposal_templates", { runId: "x" });
    expect(bad.result?.isError).toBe(true);
  });

  it("with a run, says how many more it takes and whether the person may add one", async () => {
    // The five open from the tests above.
    const r = await call(readKey, "get_proposal_templates", { runId });
    expect((r.result?.structuredContent as { run: unknown }).run).toEqual({
      runId,
      agentKind: "MENU_MARGIN",
      status: "SUCCEEDED",
      openFromOutside: 5,
      remaining: 0,
      mayPropose: true,
    });
    const cook = (await addMember(ctx, "kitchen", {}, "templates-cook")).ctx;
    await expectAppError(proposalTemplates(cook, runId), "NOT_FOUND");
    expect((await proposalTemplates(cook)).kinds.length).toBeGreaterThan(10);
  });
});
