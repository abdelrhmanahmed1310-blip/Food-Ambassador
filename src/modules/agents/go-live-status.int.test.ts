import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createApiClient } from "@/modules/api/clients";
import { businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { agentsBriefing } from "./briefing";
import { weeklyAgentDigest } from "./digest";
import { nextMonday } from "./digest-rules";
import { goLiveStatus } from "./go-live";
import { updateAgent } from "./service";

/** A new organization's set-up progress in the overview, briefing, summary and MCP (ADR-288). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("go-live-status"));
});

describe("go-live status (ADR-288)", () => {
  it("is shown only while the go-live agent is on, to settings managers", async () => {
    expect(await goLiveStatus(ctx)).toBeNull();
    expect((await agentsBriefing(ctx, { days: 7 })).goLive).toBeUndefined();
    await updateAgent(ctx, "GO_LIVE", { enabled: true, autonomy: "SUGGEST", runHour: "6" });
    const s = await goLiveStatus(ctx);
    expect(s).toMatchObject({ done: 0, total: 11, ready: false });
    expect(s!.next).toEqual([
      { step: "BRANCHES", link: "branches/new" },
      { step: "WAREHOUSES", link: "catalog/import#warehouses" },
      { step: "PRODUCTS", link: "catalog/import#products" },
    ]);
    // Counted now, not from the last run.
    await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" });
    expect(await goLiveStatus(ctx)).toMatchObject({ done: 1, total: 11 });
    expect((await agentsBriefing(ctx, { days: 7 })).goLive).toMatchObject({ done: 1 });
    const analyst = (await addMember(ctx, "analyst", {}, "go-live-analyst")).ctx;
    expect(await goLiveStatus(analyst)).toBeNull();
  });

  it("counts the steps left in the weekly summary", async () => {
    await weeklyAgentDigest(ctx.organizationId, nextMonday(businessDate(ctx.timeZone)));
    const n = await getDb().notification.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "AGENT_WEEKLY_DIGEST" },
    });
    expect(n.params).toMatchObject({ goLiveLeft: 10 });
  });

  it("answers over MCP", async () => {
    const { key } = await createApiClient(ctx, { name: "Go-live", scopes: ["mcp:read"] });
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
          params: { name: "get_go_live_status", arguments: {} },
        }),
      }),
    );
    const body = (await res.json()) as {
      result: { structuredContent: { active: boolean; done: number; steps: unknown[] } };
    };
    expect(body.result.structuredContent).toMatchObject({ active: true, done: 1 });
    expect(body.result.structuredContent.steps).toHaveLength(11);
  });
});
