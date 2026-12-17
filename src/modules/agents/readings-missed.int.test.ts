import { beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { importTemperatureLog } from "@/modules/foodsafety/log-import";
import { createCheckpoint } from "@/modules/foodsafety/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { runFoodSafety } from "./food-safety";
import { readSettings } from "./rules";

/** The food safety agent's missed temperature checks (ADR-285). */

let ctx: TenantContext;
const yesterday = () => addDays(businessDate("Asia/Riyadh"), -1);
const run = (settings: Record<string, unknown> = {}) =>
  runFoodSafety(ctx, readSettings("FOOD_SAFETY", settings), () => {});

beforeAll(async () => {
  ({ ctx } = await createTenant("readings-missed"));
  const branchId = (
    await createBranch(ctx, {
      code: "RYD",
      name: "Riyadh",
      type: "RESTAURANT",
      timeZone: "Asia/Riyadh",
    })
  ).id;
  for (const code of ["FR-01", "FZ-01"])
    await createCheckpoint(ctx, {
      branchId,
      code,
      name: code,
      kind: "FRIDGE",
      minCelsius: "0",
      maxCelsius: "5",
    });
  // Both checkpoints existed before yesterday; a new one today is not expected to have readings.
  await getDb().safetyCheckpoint.updateMany({
    where: { organizationId: ctx.organizationId },
    data: { createdAt: new Date(Date.now() - 5 * 86_400_000) },
  });
  await createCheckpoint(ctx, {
    branchId,
    code: "NEW",
    name: "New",
    kind: "FRIDGE",
    minCelsius: "0",
    maxCelsius: "5",
  });
  // FR-01 was read twice yesterday, FZ-01 once.
  const r = await importTemperatureLog(
    ctx,
    toCsv(
      ["branch_code", "checkpoint_code", "date", "time", "value_celsius"],
      [
        ["RYD", "FR-01", yesterday(), "08:00", "3"],
        ["RYD", "FR-01", yesterday(), "16:00", "4"],
        ["RYD", "FZ-01", yesterday(), "08:00", "2"],
      ],
    ),
  );
  expect(r.ok).toBe(true);
});

describe("missed temperature checks (ADR-285)", () => {
  it("reports checkpoints with fewer readings yesterday, and proposes entering the log", async () => {
    const r = await run();
    const missed = r.findings.find((f) => f.code === "READINGS_MISSED")!;
    expect(missed.params).toMatchObject({
      branch: "RYD",
      date: yesterday(),
      count: 1,
      checkpoints: "FZ-01 (1/2)",
    });
    const followUp = r.proposals.find((p) => p.kind === "FOLLOW_UP")!;
    expect(followUp).toMatchObject({
      entityType: "branch_readings",
      detail: { agentKind: "FOOD_SAFETY" },
    });
    expect(JSON.stringify(followUp.detail)).toContain("upload the temperature log");
  });

  it("follows the readings expected, or not at all", async () => {
    expect((await run({ readingsPerDay: "1" })).findings.map((f) => f.code)).not.toContain(
      "READINGS_MISSED",
    );
    expect(
      (await run({ readingsPerDay: "3" })).findings.find((f) => f.code === "READINGS_MISSED")!
        .params.count,
    ).toBe(2);
    expect((await run({ readingsPerDay: "0" })).proposals).toEqual([]);
  });
});
