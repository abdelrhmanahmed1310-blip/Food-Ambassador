import { beforeAll, describe, expect, it } from "vitest";
import type { PlatformOperator } from "@/modules/billing/platform";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { platformMetrics } from "./metrics";

/** Platform success metrics (ADR-329). */

let ctx: TenantContext;
const op: PlatformOperator = {
  id: "00000000-0000-7000-8000-000000000001",
  email: "ops@example.com",
};

beforeAll(async () => {
  ({ ctx } = await createTenant("metrics"));
  await getDb().usageDaily.create({
    data: {
      organizationId: ctx.organizationId,
      day: new Date(new Date().toISOString().slice(0, 10)),
      metric: "ai.output_tokens",
      quantity: 500n,
    },
  });
});

describe("platform success metrics (ADR-329)", () => {
  it("counts a new organization as signed up, active and not yet activated", async () => {
    const m = await platformMetrics(op);
    const month = m.months.at(-1)!;
    const row = m.byMonth.find((r) => r.month === month)!;
    expect(row.signups).toBeGreaterThanOrEqual(1);
    expect(row.active).toBeGreaterThanOrEqual(1);
    expect(row.tokens).toBeGreaterThanOrEqual(500);
    // No business record yet, and inside its first 30 days.
    expect(m.activation.pending).toBeGreaterThanOrEqual(1);
    expect(m.activation.funnel.created).toBeGreaterThanOrEqual(m.activation.funnel.firstStock);
    expect(m.cohorts.at(-1)!.month).toBe(month);
    expect(m.aiPerCustomer).not.toBeNull();
  });

  it("is for the operator only", async () => {
    await expect(platformMetrics(null as unknown as PlatformOperator)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
