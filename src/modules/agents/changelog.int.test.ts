import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { createApiClient } from "@/modules/api/clients";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentChangelog } from "./changelog";
import { setAgentRetention, updateAgent } from "./service";

/** How the agents' setup changed (ADR-264). */

let ctx: TenantContext;
let backupId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-changelog", { timeZone: "UTC" }));
  const backup = await addMember(ctx, "owner", {}, "changelog-backup");
  backupId = backup.user.id;
  await getDb().user.update({ where: { id: backupId }, data: { name: "Backup Person" } });
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: false,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: false,
    autonomy: "SUGGEST",
    runHour: "7",
    settings: { targetPercent: "28", escalateBackupUserId: backupId },
  });
  await setAgentRetention(ctx, "24");
});

describe("agent changelog (ADR-264)", () => {
  it("lists setup changes newest first, field by field, with people named", async () => {
    const log = await agentChangelog(ctx);
    expect(log.entries.map((e) => [e.action, e.agent])).toEqual([
      ["retention_set", null],
      ["updated", "MENU_MARGIN"],
      ["updated", "MENU_MARGIN"],
    ]);
    const owner = (await getDb().user.findUniqueOrThrow({ where: { id: ctx.userId } })).name;
    expect(log.entries[1]).toMatchObject({ by: owner, via: null });
    const changed = (log.entries[1]!.changes as { changed: Record<string, unknown> }).changed;
    expect(changed.runHour).toEqual({ from: 6, to: 7 });
    expect(changed.escalateBackupUserId).toEqual({ from: null, to: "Backup Person" });
    expect(JSON.stringify(log)).not.toContain(backupId);
    // Only one agent's changes, without the organization-wide ones.
    expect((await agentChangelog(ctx, { agent: "REPLENISHMENT" })).entries).toEqual([]);
  });

  it("is for settings managers, and over MCP", async () => {
    const analyst = (await addMember(ctx, "analyst", {}, "changelog-analyst")).ctx;
    await expectAppError(agentChangelog(analyst), "FORBIDDEN");
    const key = (await createApiClient(ctx, { name: "Read", scopes: ["mcp:read"] })).key;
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
          params: { name: "get_agent_changelog", arguments: { days: 7, agent: "MENU_MARGIN" } },
        }),
      }),
    );
    const body = (await res.json()) as {
      result: { structuredContent: { days: number; entries: Array<{ action: string }> } };
    };
    expect(body.result.structuredContent.days).toBe(7);
    expect(body.result.structuredContent.entries.map((e) => e.action)).toEqual([
      "updated",
      "updated",
    ]);
  });
});
