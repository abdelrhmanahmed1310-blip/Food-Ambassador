import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { withTenantTx } from "./transactions";

/** One snapshot for reads that combine several queries (workforce plan). */

let ctx: TenantContext;
let n = 0;

beforeAll(async () => {
  ({ ctx } = await createTenant("repeatable-read", { timeZone: "UTC" }));
});

afterAll(async () => {
  await getDb().$disconnect();
});

// Counts branches, then commits a new one from another connection, then counts again.
const countAroundAWrite = (options: { repeatableRead?: boolean }) =>
  withTenantTx(
    ctx.organizationId,
    async (tx) => {
      const where = { organizationId: ctx.organizationId };
      const before = await tx.branch.count({ where });
      n += 1;
      await createBranch(ctx, { code: `RR-${n}`, name: `Branch ${n}`, type: "RESTAURANT" });
      const after = await tx.branch.count({ where });
      return { before, after };
    },
    options,
  );

describe("tenant transactions on one snapshot", () => {
  it("don't see a write committed in the middle", async () => {
    const r = await countAroundAWrite({ repeatableRead: true });
    expect(r.after).toBe(r.before);
  });

  it("while by default each query sees what was committed before it", async () => {
    const r = await countAroundAWrite({});
    expect(r.after).toBe(r.before + 1);
  });
});
