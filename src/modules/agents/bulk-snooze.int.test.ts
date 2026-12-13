import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { snoozeProposals } from "./bulk";
import { updateAgent } from "./service";

/** Snoozing several proposals together (ADR-239). */

let ctx: TenantContext;
let jedManager: TenantContext;
const ids: Record<string, string> = {};
const today = businessDate("UTC");

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-bulk-snooze", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  jedManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: jed }, "bsnooze-jed")
  ).ctx;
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
    },
  });
  for (const [key, branchId] of [
    ["Jeddah 1", jed],
    ["Jeddah 2", jed],
    ["Riyadh", ruh],
  ] as const)
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId,
        },
      })
    ).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

const until = async (key: string) =>
  (await getDb().agentProposal.findUniqueOrThrow({ where: { id: ids[key] } })).snoozedUntil;

describe("snoozing several together (ADR-239)", () => {
  it("refuses a wrong day count or date for the whole batch", async () => {
    await expectAppError(
      snoozeProposals(jedManager, { ids: [ids["Jeddah 1"], ids["Jeddah 2"]], days: 5 }),
      "VALIDATION_FAILED",
    );
    await expectAppError(
      snoozeProposals(jedManager, { ids: [ids["Jeddah 1"], ids["Jeddah 2"]], until: today }),
      "BUSINESS_RULE_VIOLATION",
    );
    expect(await until("Jeddah 1")).toBeNull();
  });

  it("snoozes each on its own; one the person can't decide is listed", async () => {
    const r = await snoozeProposals(jedManager, {
      ids: [ids["Jeddah 1"], ids["Jeddah 2"], ids.Riyadh],
      until: addDays(today, 5),
    });
    expect(r.snoozed).toEqual([ids["Jeddah 1"], ids["Jeddah 2"]]);
    expect(r.failed.map((f) => [f.title, f.code])).toEqual([["Riyadh", "FORBIDDEN"]]);
    expect(await until("Jeddah 2")).toEqual(new Date(`${addDays(today, 5)}T00:00:00Z`));
    expect(await until("Riyadh")).toBeNull();
  });

  it("or for a number of days", async () => {
    const r = await snoozeProposals(ctx, { ids: [ids.Riyadh], days: 3 });
    expect(r.snoozed).toEqual([ids.Riyadh]);
    expect(await until("Riyadh")).not.toBeNull();
  });
});
