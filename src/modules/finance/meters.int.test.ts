import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { deleteMeterReading, listMeterReadings, recordMeterReading } from "./meters";

/** Utility meter readings per branch (ADR-268). */

let ctx: TenantContext;
let today: string;
let a: string;
let b: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("meters", { timeZone: "UTC" }));
  today = businessDate(ctx.timeZone);
  a = (await createBranch(ctx, { code: "MTA", name: "A", type: "RESTAURANT" })).id;
  b = (await createBranch(ctx, { code: "MTB", name: "B", type: "RESTAURANT" })).id;
});

describe("meter readings (ADR-268)", () => {
  it("records one reading per branch, meter and day, audited, never in the future", async () => {
    const r = await recordMeterReading(ctx, {
      branchId: a,
      meter: "ELECTRICITY",
      readOn: addDays(today, -7),
      reading: "1200.5",
      note: "Main board",
    });
    await recordMeterReading(ctx, {
      branchId: a,
      meter: "ELECTRICITY",
      readOn: today,
      reading: "1300",
    });
    await expectAppError(
      recordMeterReading(ctx, {
        branchId: a,
        meter: "ELECTRICITY",
        readOn: today,
        reading: "1301",
      }),
      "CONFLICT",
    );
    await expectAppError(
      recordMeterReading(ctx, {
        branchId: a,
        meter: "WATER",
        readOn: addDays(today, 1),
        reading: "1",
      }),
      "BUSINESS_RULE_VIOLATION",
    );
    for (const bad of [{ reading: "-1" }, { reading: "x" }, { meter: "STEAM" }])
      await expectAppError(
        recordMeterReading(ctx, {
          branchId: a,
          meter: "WATER",
          readOn: today,
          reading: "5",
          ...bad,
        }),
        "VALIDATION_FAILED",
      );
    expect(
      (await listMeterReadings(ctx)).map((x) => [x.branch, x.meter, x.readOn, x.reading, x.note]),
    ).toEqual([
      ["MTA", "ELECTRICITY", today, "1300.000", null],
      ["MTA", "ELECTRICITY", addDays(today, -7), "1200.500", "Main board"],
    ]);
    const audit = await getDb().auditEvent.count({
      where: {
        organizationId: ctx.organizationId,
        action: "meter_reading.recorded",
        entityId: r.id,
      },
    });
    expect(audit).toBe(1);
  });

  it("keeps to the branches a person works in", async () => {
    await recordMeterReading(ctx, { branchId: b, meter: "GAS", readOn: today, reading: "40" });
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: b }, "meters-b")
    ).ctx;
    const seen = await listMeterReadings(manager);
    expect(seen.map((x) => x.branch)).toEqual(["MTB"]);
    const theirs = (await listMeterReadings(ctx)).find((x) => x.branch === "MTA")!;
    await expectAppError(deleteMeterReading(manager, theirs.id), "NOT_FOUND");
    await expectAppError(
      recordMeterReading(manager, { branchId: a, meter: "GAS", readOn: today, reading: "1" }),
      "FORBIDDEN",
    );
  });

  it("deletes a wrong reading, audited", async () => {
    const r = (await listMeterReadings(ctx)).find((x) => x.branch === "MTB")!;
    await deleteMeterReading(ctx, r.id);
    expect((await listMeterReadings(ctx)).some((x) => x.id === r.id)).toBe(false);
    expect(
      await getDb().auditEvent.count({
        where: {
          organizationId: ctx.organizationId,
          action: "meter_reading.deleted",
          entityId: r.id,
        },
      }),
    ).toBe(1);
  });
});
