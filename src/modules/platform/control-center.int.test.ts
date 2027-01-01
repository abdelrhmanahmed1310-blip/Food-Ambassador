import { beforeAll, describe, expect, it } from "vitest";
import type { PlatformOperator } from "@/modules/billing/platform";
import type { TenantContext } from "@/modules/tenancy/context";
import { getAuth } from "@/server/auth/auth";
import { getDb } from "@/server/db/client";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { createTenant } from "../../../test/support/factories";
import { controlCenter } from "./control-center";
import { purgeSecurityEvents, recordSecurityEvent } from "./security";

/** Admin Control Center (ADR-328). */

let ctx: TenantContext;
const op: PlatformOperator = {
  id: "00000000-0000-7000-8000-000000000001",
  email: "ops@example.com",
};
const email = `cc-${Date.now()}@example.com`;

beforeAll(async () => {
  ({ ctx } = await createTenant("control-center"));
  const today = new Date(new Date().toISOString().slice(0, 10));
  await getDb().usageDaily.create({
    data: {
      organizationId: ctx.organizationId,
      day: today,
      metric: "ai.input_tokens",
      quantity: 1200n,
    },
  });
});

describe("Admin Control Center (ADR-328)", () => {
  it("records sign-ups, sign-ins and failed attempts from the auth API", async () => {
    const auth = getAuth();
    const headers = new Headers({ "user-agent": "vitest" });
    await auth.api.signUpEmail({
      body: { email, password: "Correct-horse-9", name: "Cee" },
      headers,
    });
    await auth.api.signInEmail({ body: { email, password: "Correct-horse-9" }, headers });
    for (let i = 0; i < 3; i++)
      await auth.api
        .signInEmail({ body: { email, password: "wrong-password-1" }, headers })
        .catch(() => undefined);
    const kinds = (
      await withSystemTx((tx) =>
        tx.securityEvent.findMany({
          where: { occurredAt: { gte: new Date(Date.now() - 60_000) } },
          orderBy: { occurredAt: "asc" },
        }),
      )
    ).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["ACCOUNT_CREATED", "SIGN_IN", "SIGN_IN_FAILED"]));
  });

  it("shows organizations, usage and repeated failures to the operator only", async () => {
    const c = await controlCenter(op);
    const org = c.organizations.find((o) => o.id === ctx.organizationId)!;
    expect(org).toMatchObject({ members: 1, aiTokens: 1200, plan: null });
    expect(c.usage.find((u) => u.metric === "ai.input_tokens")!.thisMonth).toBeGreaterThanOrEqual(
      1200,
    );
    expect(c.security.repeatedByEmail.map(([k]) => k)).toContain(email);
    expect(c.security.week.find((w) => w.kind === "SIGN_IN_FAILED")!.count).toBeGreaterThanOrEqual(
      3,
    );
    expect(
      (await controlCenter(op, { kind: "SIGN_IN_FAILED" })).security.events.every(
        (e) => e.kind === "SIGN_IN_FAILED",
      ),
    ).toBe(true);
    await expect(controlCenter(null as unknown as PlatformOperator)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("keeps security events away from tenants, and removes them after 180 days", async () => {
    await expect(
      withTenantTx(ctx.organizationId, (tx) => tx.securityEvent.findMany()),
    ).rejects.toThrow();
    await recordSecurityEvent({ kind: "PASSWORD_CHANGED", userId: ctx.userId });
    const old = await withSystemTx((tx) =>
      tx.securityEvent.create({
        data: { kind: "SIGN_IN", occurredAt: new Date("2000-01-01T00:00:00Z") },
      }),
    );
    const r = await purgeSecurityEvents();
    expect(r.purged).toBeGreaterThanOrEqual(1);
    expect(
      await withSystemTx((tx) => tx.securityEvent.findUnique({ where: { id: old.id } })),
    ).toBeNull();
  });
});
