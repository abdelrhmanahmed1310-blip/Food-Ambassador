import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { updateAgent } from "./service";
import { agentValue } from "./value-report";

/** What the agents found or saved, month by month (ADR-252). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-value", { timeZone: "UTC" }));
  await updateAgent(ctx, "INVOICE_MATCHING", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "INVOICE_MATCHING" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
      findings: [],
    },
  });
  const p = (status: "APPROVED" | "REJECTED" | "OPEN", total: string, decidedAt: Date | null) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "CREDIT_REQUEST",
        status,
        title: `Credit ${total}`,
        detail: { total, currency: "SAR" },
        decidedAt,
      },
    });
  const now = new Date();
  await p("APPROVED", "100.00", now);
  await p("APPROVED", "25.50", now);
  // Not counted: rejected, still open.
  await p("REJECTED", "999.00", now);
  await p("OPEN", "500.00", null);
});

describe("agent value", () => {
  it("adds up this month's approved credit requests, per agent and in total", async () => {
    const r = await agentValue(ctx, 3);
    expect(r.months).toHaveLength(3);
    const thisMonth = r.months.at(-1)!;
    const line = {
      metric: "CREDITS_REQUESTED",
      count: 2,
      amounts: [{ currency: "SAR", amount: "125.50" }],
    };
    expect(thisMonth.total).toEqual([line]);
    expect(thisMonth.byAgent).toEqual([{ agent: "INVOICE_MATCHING", lines: [line] }]);
    expect(r.months[0]!.total).toEqual([]);
  });

  it("shows only the agents a person may see", async () => {
    // A kitchen member sees no agents at all.
    const cook = (await addMember(ctx, "kitchen", {}, "value-cook")).ctx;
    await expectAppError(agentValue(cook), "FORBIDDEN");
    // An analyst sees some agents, not invoice matching.
    const analyst = (await addMember(ctx, "analyst", {}, "value-analyst")).ctx;
    expect((await agentValue(analyst, 1)).months[0]!.total).toEqual([]);
  });
});
