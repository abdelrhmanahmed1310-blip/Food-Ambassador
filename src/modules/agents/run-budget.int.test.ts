import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { createTenant } from "../../../test/support/factories";
import { getRun, runAgentNow, setRunTimeBudgetForTests, updateAgent } from "./service";

/** A run past its time budget stops at its next step and says so (ADR-256). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("run-budget"));
  await updateAgent(ctx, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
});

afterEach(() => setRunTimeBudgetForTests(null));

describe("agent run time budget", () => {
  it("records a run past its budget as failed, with why", async () => {
    setRunTimeBudgetForTests(-1);
    const r = await runAgentNow(ctx, "DAILY_CLOSE");
    const run = await getRun(ctx, r.runId);
    expect(run.status).toBe("FAILED");
    expect(run.error).toMatch(/took longer than .* minutes and was stopped/);
    expect(run.findings).toEqual([]);
  });

  it("lets a run within its budget finish", async () => {
    const r = await runAgentNow(ctx, "DAILY_CLOSE");
    expect((await getRun(ctx, r.runId)).status).toBe("SUCCEEDED");
  });
});
