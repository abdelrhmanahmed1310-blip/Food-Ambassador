import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentLimitSuggestions, applyLimitSuggestion } from "./limit-suggestions";
import { updateAgent } from "./service";

/** Limits suggested from approval history (ADR-176). */

let ctx: TenantContext;

async function decided(
  kind: "PRICE_CHANGE" | "PURCHASE_ORDER",
  agentKind: "MENU_MARGIN" | "REPLENISHMENT",
  detail: Record<string, unknown>,
  status: "APPROVED" | "REJECTED",
  rejectionReason: string | null = null,
  daysAgo = 3,
) {
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: agentKind },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "MANUAL",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  await db.agentProposal.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind,
      title: "x",
      detail: detail as object,
      status,
      rejectionReason,
      decidedAt: new Date(Date.now() - daysAgo * 86_400_000),
      decidedByUserId: ctx.userId,
    },
  });
}

beforeAll(async () => {
  ({ ctx } = await createTenant("limit-suggestions"));
  await updateAgent(ctx, "MENU_MARGIN", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  await updateAgent(ctx, "REPLENISHMENT", {
    enabled: true,
    autonomy: "DRAFT",
    runHour: "6",
    settings: { maxOrderAmount: "500" },
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("limits suggested from approval history (ADR-176)", () => {
  it("suggests the highest approval below the lowest wrong-amount rejection, and applies it on request", async () => {
    expect(await agentLimitSuggestions(ctx)).toEqual([]);
    // Ten price rises of 4 % approved, one of 12 % approved, one of 10 % rejected as the wrong amount.
    for (let i = 0; i < 10; i++)
      await decided(
        "PRICE_CHANGE",
        "MENU_MARGIN",
        { price: "25.00", newPrice: "26.00" },
        "APPROVED",
      );
    await decided("PRICE_CHANGE", "MENU_MARGIN", { price: "25.00", newPrice: "28.00" }, "APPROVED");
    await decided(
      "PRICE_CHANGE",
      "MENU_MARGIN",
      { price: "20.00", newPrice: "22.00" },
      "REJECTED",
      "WRONG_AMOUNT",
    );
    // Too old to count.
    await decided(
      "PRICE_CHANGE",
      "MENU_MARGIN",
      { price: "20.00", newPrice: "20.20" },
      "REJECTED",
      "WRONG_AMOUNT",
      120,
    );
    // Orders: ten approved up to 1 800 in the organization's currency; one in another currency is ignored.
    for (let i = 0; i < 9; i++)
      await decided(
        "PURCHASE_ORDER",
        "REPLENISHMENT",
        { total: "900.00", currency: ctx.baseCurrency },
        "APPROVED",
      );
    await decided(
      "PURCHASE_ORDER",
      "REPLENISHMENT",
      { total: "1800.00", currency: ctx.baseCurrency },
      "APPROVED",
    );
    await decided(
      "PURCHASE_ORDER",
      "REPLENISHMENT",
      { total: "99999.00", currency: "XXX" },
      "APPROVED",
    );
    await decided(
      "PURCHASE_ORDER",
      "REPLENISHMENT",
      { total: "50.00", currency: ctx.baseCurrency },
      "REJECTED",
      "NOT_NEEDED",
    );

    const s = await agentLimitSuggestions(ctx);
    expect(s).toEqual([
      {
        agent: "REPLENISHMENT",
        setting: "maxOrderAmount",
        current: "500.00",
        suggested: "1800.00",
        approved: 10,
        highestApproved: "1800.00",
        lowestWrongAmount: null,
        windowDays: 90,
      },
      {
        agent: "MENU_MARGIN",
        setting: "maxIncreasePercent",
        current: "5.0",
        suggested: "4.0",
        approved: 11,
        highestApproved: "12.0",
        lowestWrongAmount: "10.0",
        windowDays: 90,
      },
    ]);

    await applyLimitSuggestion(ctx, "MENU_MARGIN");
    const stored = await getDb().agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "MENU_MARGIN" },
    });
    expect((stored.settings as { maxIncreasePercent: number }).maxIncreasePercent).toBe(4);
    // Once used, it is no longer suggested; the other one still is.
    expect((await agentLimitSuggestions(ctx)).map((x) => x.agent)).toEqual(["REPLENISHMENT"]);
    await expectAppError(applyLimitSuggestion(ctx, "MENU_MARGIN"), "BUSINESS_RULE_VIOLATION");
    const audit = await getDb().auditEvent.count({
      where: { organizationId: ctx.organizationId, action: "agent.updated", entityId: stored.id },
    });
    expect(audit).toBeGreaterThanOrEqual(2);
  });

  it("is for settings managers only", async () => {
    const cook = (await addMember(ctx, "kitchen", {}, "limit-suggestions-cook")).ctx;
    await expectAppError(agentLimitSuggestions(cook), "FORBIDDEN");
  });
});
