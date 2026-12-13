import { beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { compareWithPreviousRun, updateAgent } from "./service";

/** What changed since the previous run (ADR-260). */

let ctx: TenantContext;
let a: string;
let b: string;
const runs: Record<string, string> = {};

beforeAll(async () => {
  ({ ctx } = await createTenant("run-compare", { timeZone: "UTC" }));
  a = (await createBranch(ctx, { code: "AAA", name: "A", type: "RESTAURANT" })).id;
  b = (await createBranch(ctx, { code: "BBB", name: "B", type: "RESTAURANT" })).id;
  await updateAgent(ctx, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "DAILY_CLOSE" },
  });
  const f = (code: string, branchId: string, n: number) => ({
    severity: "WARNING",
    code,
    params: { n },
    branchId,
  });
  const run = async (
    name: string,
    hoursAgo: number,
    findings: unknown[],
    extra: { status?: "FAILED"; branchId?: string } = {},
  ) => {
    runs[name] = (
      await db.agentRun.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          trigger: "SCHEDULE",
          status: extra.status ?? "SUCCEEDED",
          startedAt: new Date(Date.now() - hoursAgo * 3_600_000),
          finishedAt: new Date(),
          branchId: extra.branchId,
          findings: findings as object[],
        },
      })
    ).id;
  };
  await run("first", 50, [f("CASH_DIFFERENCE", a, 1), f("NO_SALES", b, 1)]);
  await run("failed", 30, [], { status: "FAILED" });
  await run("branchOnly", 26, [f("VOIDS_HIGH", a, 1)], { branchId: a });
  await run("second", 2, [f("CASH_DIFFERENCE", a, 3), f("VOIDS_HIGH", b, 2)]);
});

describe("compare with the previous run (ADR-260)", () => {
  it("has nothing to compare on the first run", async () => {
    expect(await compareWithPreviousRun(ctx, runs.first!)).toEqual({
      previous: null,
      added: [],
      still: [],
      resolved: [],
    });
  });

  it("compares with the last successful run for the whole organization", async () => {
    const c = await compareWithPreviousRun(ctx, runs.second!);
    // Not the failed run, not the branch's own run.
    expect(c.previous?.id).toBe(runs.first);
    expect(c.added.map((f) => [f.code, f.index])).toEqual([["VOIDS_HIGH", 1]]);
    expect(c.still.map((f) => [f.code, f.params.n])).toEqual([["CASH_DIFFERENCE", 3]]);
    expect(c.resolved.map((f) => f.code)).toEqual(["NO_SALES"]);
  });

  it("shows a branch manager only their branch's findings in both runs", async () => {
    const manager = (
      await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: a }, "compare-a")
    ).ctx;
    const c = await compareWithPreviousRun(manager, runs.second!);
    expect([c.added.length, c.still.map((f) => f.code), c.resolved.length]).toEqual([
      0,
      ["CASH_DIFFERENCE"],
      0,
    ]);
    // The branch's own run has no earlier one for that branch.
    expect((await compareWithPreviousRun(manager, runs.branchOnly!)).previous).toBeNull();
  });
});
