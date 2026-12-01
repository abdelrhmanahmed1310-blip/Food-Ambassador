import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRegister } from "@/modules/pos/service";
import { createBranch } from "@/modules/sites/branches";
import { createWarehouse } from "@/modules/sites/warehouses";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { listProposals, runAgentNow, updateAgent } from "./service";

/** The daily close agent holding tills left open, within limits (ADR-201). */

let ctx: TenantContext;
const shifts: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("hold-act"));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  const warehouseId = (
    await createWarehouse(ctx, { branchId, code: "MAIN", name: "Main", type: "MAIN" })
  ).id;
  // Two tills left open: one for 50 hours, one for 30.
  for (const [code, hours] of [
    ["OLD", 50],
    ["NEW", 30],
  ] as const) {
    const register = await createRegister(ctx, { branchId, warehouseId, code, name: code });
    shifts[code] = (
      await getDb().posShift.create({
        data: {
          organizationId: ctx.organizationId,
          number: `S-${code}`,
          registerId: register.id,
          openingFloat: "0",
          openedByUserId: ctx.userId,
          openedAt: new Date(Date.now() - hours * 3_600_000),
        },
      })
    ).id;
  }
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("holding tills left open (ADR-201)", () => {
  it("holds by itself only shifts open at least the set hours, and never closes them", async () => {
    await updateAgent(ctx, "DAILY_CLOSE", {
      enabled: true,
      autonomy: "ACT",
      runHour: "6",
      settings: { holdAfterHours: "48", maxActionsPerRun: "3", holdHours: "0" },
    });
    expect((await runAgentNow(ctx, "DAILY_CLOSE")).error).toBeUndefined();
    const rows = await getDb().posShift.findMany({
      where: { organizationId: ctx.organizationId },
      select: { id: true, status: true, heldAt: true, heldReason: true },
    });
    const by = (id: string) => rows.find((r) => r.id === id)!;
    // The 50-hour shift is held, still open, with nothing counted.
    expect(by(shifts.OLD)).toMatchObject({
      status: "OPEN",
      heldReason: expect.stringMatching(/agent/),
    });
    expect(by(shifts.OLD).heldAt).not.toBeNull();
    // The 30-hour one waits for a person.
    expect(by(shifts.NEW).heldAt).toBeNull();
    const done = (await listProposals(ctx, { status: "APPROVED" })).items.filter(
      (p) => p.kind === "HOLD_TILL",
    );
    expect(done.map((p) => [p.entityId, p.actedByAgent])).toEqual([[shifts.OLD, true]]);
    const open = (await listProposals(ctx)).items.filter((p) => p.kind === "HOLD_TILL");
    expect(open.map((p) => p.entityId)).toEqual([shifts.NEW]);
    // A held shift is not proposed again.
    await runAgentNow(ctx, "DAILY_CLOSE");
    expect(
      (await listProposals(ctx)).items.filter((p) => p.kind === "HOLD_TILL").map((p) => p.entityId),
    ).toEqual([shifts.NEW]);
  });
});
