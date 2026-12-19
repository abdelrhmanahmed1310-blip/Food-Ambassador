import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createApiClient } from "@/modules/api/clients";
import { createRegister } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentReadiness } from "./readiness";
import { updateAgent } from "./service";

/** The agents' setup check (ADR-243). */

let ctx: TenantContext;

const of = async (kind: string) => (await agentReadiness(ctx)).find((a) => a.kind === kind)!;
const check = async (kind: string, key: string) =>
  (await of(kind)).checks.find((c) => c.key === key)!;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-setup", { timeZone: "UTC" }));
});

describe("agent setup check", () => {
  it("lists every agent, none ready in an empty organization but the go-live agent", async () => {
    const all = await agentReadiness(ctx);
    expect(all).toHaveLength(18);
    // The go-live agent needs no data: it is what tells a new organization what to set up (ADR-283).
    expect(all.filter((a) => a.ready).map((a) => a.kind)).toEqual(["GO_LIVE"]);
    expect(all.every((a) => !a.enabled)).toBe(true);
    // The owner could switch any of them on.
    expect(all.every((a) => a.checks[0]!.key === "ACCESS" && a.checks[0]!.ok)).toBe(true);
    expect(await check("DAILY_CLOSE", "REGISTERS")).toMatchObject({
      ok: false,
      required: true,
      count: 0,
      link: "pos",
    });
  });

  it("counts the organization's data: a till makes daily close ready", async () => {
    const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
      .id;
    const warehouseId = (
      await createWarehouse(ctx, { branchId, code: "JED-K", name: "Kitchen", type: "MAIN" })
    ).id;
    await createRegister(ctx, { branchId, warehouseId, code: "T1", name: "Till" });
    expect(await check("DAILY_CLOSE", "REGISTERS")).toMatchObject({ ok: true, count: 1 });
    expect((await of("DAILY_CLOSE")).ready).toBe(true);
  });

  it("reads the agent's own settings: the win-back message", async () => {
    expect(await check("WIN_BACK", "WIN_BACK_MESSAGE")).toMatchObject({
      ok: false,
      link: "agents",
    });
    await updateAgent(ctx, "WIN_BACK", {
      enabled: false,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: { message: "We miss you — 10% off this week." },
    });
    expect(await check("WIN_BACK", "WIN_BACK_MESSAGE")).toMatchObject({ ok: true });
  });

  it("checks a switched-on agent's run-as person, not the person looking", async () => {
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: "6",
      settings: {},
    });
    expect((await of("DAILY_CLOSE")).enabled).toBe(true);
    expect(await check("DAILY_CLOSE", "ACCESS")).toMatchObject({ ok: true });
    // The run-as person loses their roles: the agent can no longer work.
    const other = await addMember(ctx, "analyst", {}, "setup-analyst");
    await getDb().agent.update({
      where: { organizationId_kind: { organizationId: ctx.organizationId, kind: "DAILY_CLOSE" } },
      data: { runAsUserId: other.user.id },
    });
    expect(await check("DAILY_CLOSE", "ACCESS")).toMatchObject({ ok: true });
    await getDb().membershipRole.deleteMany({ where: { membershipId: other.membership.id } });
    expect(await check("DAILY_CLOSE", "ACCESS")).toMatchObject({ ok: false });
    expect((await of("DAILY_CLOSE")).ready).toBe(false);
  });

  it("is for settings managers only", async () => {
    const analyst = await addMember(ctx, "analyst", {}, "setup-reader");
    await expectAppError(agentReadiness(analyst.ctx), "FORBIDDEN");
  });

  it("answers over MCP with the same checks", async () => {
    const { key } = await createApiClient(ctx, { name: "Setup", scopes: ["mcp:read"] });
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
          params: { name: "get_agent_setup", arguments: {} },
        }),
      }),
    );
    const body = (await res.json()) as {
      result: { structuredContent: { agents: Array<{ kind: string; ready: boolean }> } };
    };
    const agents = body.result.structuredContent.agents;
    expect(agents).toHaveLength(18);
    expect(agents.find((a) => a.kind === "REPLENISHMENT")).toMatchObject({ ready: false });
  });
});
