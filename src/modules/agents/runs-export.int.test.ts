import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { agentRunsCsv, RUNS_HEADERS } from "./runs-export";
import { listRuns, updateAgent } from "./service";

/** Runs counted for a person's branches, and exported (ADR-238). */

let ctx: TenantContext;
let ruhManager: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-runs-export", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  ruhManager = (
    await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId: ruh }, "runs-ruh")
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
  // One organization-wide run: findings and proposals for both branches.
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      startedAt: new Date("2026-12-01T06:00:00Z"),
      finishedAt: new Date("2026-12-01T06:01:00Z"),
      findings: [
        { severity: "CRITICAL", code: "X", params: {}, branchId: jed },
        { severity: "WARNING", code: "X", params: {}, branchId: jed },
        { severity: "WARNING", code: "X", params: {}, branchId: ruh },
        { severity: "INFO", code: "X", params: {} },
      ],
    },
  });
  for (const [branchId, title] of [
    [jed, "Jeddah NC"],
    [ruh, "Riyadh NC"],
  ])
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId,
      },
    });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("runs for a person's branches, and the export (ADR-238)", () => {
  it("counts findings and proposals for the person's branches", async () => {
    const [all] = await listRuns(ctx);
    expect(all.counts).toEqual({
      findings: 4,
      critical: 1,
      warning: 2,
      info: 1,
      proposals: 2,
      partial: false,
    });
    const [mine] = await listRuns(ruhManager);
    expect(mine.counts).toEqual({
      findings: 2,
      critical: 0,
      warning: 1,
      info: 1,
      proposals: 1,
      partial: true,
    });
  });

  it("exports the same rows as CSV", async () => {
    // The file starts with a byte-order mark and uses CRLF, for Excel.
    const lines = (await agentRunsCsv(ruhManager))
      .replace(/^\uFEFF/, "")
      .trim()
      .split(/\r?\n/);
    expect(lines[0]).toBe(RUNS_HEADERS.join(","));
    expect(lines[1]).toBe(
      "2026-12-01T06:00:00.000Z,2026-12-01T06:01:00.000Z,FOOD_SAFETY,,SCHEDULE,SUCCEEDED,0,1,1,1,yes,",
    );
  });
});
