import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { updateAgent } from "@/modules/agents/service";
import { createApiClient } from "@/modules/api/clients";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";

/** The runs and inbox files over MCP (ADR-241). */

let ctx: TenantContext;
let key: string;

const call = async (args: Record<string, unknown>) => {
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
        id: 1,
        method: "tools/call",
        params: { name: "export_agent_records", arguments: args },
      }),
    }),
  );
  return ((await res.json()) as { result: { structuredContent?: Record<string, unknown> } }).result
    .structuredContent as { filename: string; rows: number; csv: string } | undefined;
};

beforeAll(async () => {
  ({ ctx } = await createTenant("mcp-exports", { timeZone: "UTC" }));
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
      findings: [{ severity: "WARNING", code: "X", params: {}, branchId }],
    },
  });
  await db.agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind: "RAISE_NC",
      title: "Fridge too warm",
      branchId,
    },
  });
  key = (await createApiClient(ctx, { name: "Audit", scopes: ["mcp:read"] })).key;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("exports over MCP (ADR-241)", () => {
  it("returns the runs file as plain CSV text", async () => {
    const r = await call({ what: "runs" });
    expect(r?.filename).toBe("agent-runs.csv");
    expect(r?.rows).toBe(1);
    expect(r?.csv.startsWith("started_at,")).toBe(true);
    expect(r?.csv).not.toContain("\r");
    expect(r?.csv).toContain(",FOOD_SAFETY,,SCHEDULE,SUCCEEDED,0,1,0,1,no,");
  });

  it("returns the inbox file with its filters", async () => {
    const open = await call({ what: "inbox", status: "OPEN" });
    expect(open?.rows).toBe(1);
    expect(open?.csv).toContain(",Fridge too warm,OPEN,JED,");
    const none = await call({ what: "inbox", status: "OPEN", kind: "REORDER" });
    expect(none?.rows).toBe(0);
  });
});
