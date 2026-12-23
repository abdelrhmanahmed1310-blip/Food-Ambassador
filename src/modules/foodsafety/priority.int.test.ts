import { beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { listNonConformances, raiseNonConformance, startInvestigation } from "./nonconformances";
import { escalateNonConformances, responseTargets, setResponseTargets } from "./priority";

/** Risk priority P1–P4, response targets and escalation (ADR-301). */

let ctx: TenantContext;
let cairo: string;
let giza: string;
let cairoLead: { user: { id: string }; ctx: TenantContext };
let gizaLead: { user: { id: string }; ctx: TenantContext };

const notices = (kind: string, entityId: string) =>
  getDb().notification.findMany({
    where: { organizationId: ctx.organizationId, kind, entityId },
    select: { userId: true, params: true },
  });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("priority"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  giza = (await createBranch(ctx, { code: "GIZ", name: "Giza", type: "RESTAURANT" })).id;
  cairoLead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
  gizaLead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: giza });
});

describe("risk priority (ADR-301)", () => {
  it("tells the branch's food safety managers at once about a P1, and only a P1", async () => {
    const p1 = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Glass in the prep area",
      description: "Broken jar near the salad station",
      severity: "CRITICAL",
    });
    const told = (await notices("NC_CRITICAL_RAISED", p1.id)).map((n) => n.userId);
    expect(told).toContain(cairoLead.user.id);
    expect(told).not.toContain(gizaLead.user.id);
    // Not the person who raised it.
    expect(told).not.toContain(ctx.userId);
    const p4 = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Label faded",
      description: "Shelf label hard to read",
      severity: "LOW",
    });
    expect(await notices("NC_CRITICAL_RAISED", p4.id)).toHaveLength(0);
    const rows = await listNonConformances(ctx, { open: true });
    expect(rows.find((r) => r.id === p1.id)!.response).toMatchObject({
      priority: "P1",
      responseLate: false,
    });
    expect(rows.find((r) => r.id === p4.id)!.response.priority).toBe("P4");
  });

  it("escalates once past the time to respond, and again past the time to resolve", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Walk-in at 9 °C",
      description: "Door left open",
      severity: "CRITICAL",
    });
    const db = getDb();
    await db.nonConformance.update({ where: { id: nc.id }, data: { raisedAt: hoursAgo(2) } });
    await escalateNonConformances();
    let row = await db.nonConformance.findUniqueOrThrow({ where: { id: nc.id } });
    expect(row.escalationLevel).toBe(1);
    let told = await notices("NC_ESCALATED", nc.id);
    expect(told.map((n) => n.userId)).toContain(cairoLead.user.id);
    expect(told.map((n) => n.userId)).not.toContain(gizaLead.user.id);
    expect(told[0].params).toMatchObject({ priority: "P1", step: "respond" });
    // The next hour sends nothing new.
    await escalateNonConformances();
    expect(await notices("NC_ESCALATED", nc.id)).toHaveLength(told.length);
    // Investigating answers it, but it must still be resolved in time.
    await startInvestigation(ctx, nc.id, { rootCause: "Door closer broken" });
    await db.nonConformance.update({ where: { id: nc.id }, data: { raisedAt: hoursAgo(30) } });
    await escalateNonConformances();
    row = await db.nonConformance.findUniqueOrThrow({ where: { id: nc.id } });
    expect(row.escalationLevel).toBe(2);
    told = await notices("NC_ESCALATED", nc.id);
    // The owner (settings manager) hears at the second step.
    expect(told.some((n) => n.userId === ctx.userId)).toBe(true);
    // Nothing was closed or changed by the escalation.
    expect(row.status).toBe("INVESTIGATING");
    const rows = await listNonConformances(ctx, { open: true });
    expect(rows.find((r) => r.id === nc.id)!.response.resolveLate).toBe(true);
  });

  it("lets organization-wide managers set the targets, checked", async () => {
    const ok = {
      P1: { respondHours: "2", resolveDays: "1" },
      P2: { respondHours: "8", resolveDays: "3" },
      P3: { respondHours: "24", resolveDays: "10" },
      P4: { respondHours: "72", resolveDays: "30" },
    };
    await expectAppError(setResponseTargets(cairoLead.ctx, ok), "FORBIDDEN");
    await expectAppError(
      setResponseTargets(ctx, { ...ok, P1: { respondHours: "48", resolveDays: "1" } }),
      "VALIDATION_FAILED",
    );
    await setResponseTargets(ctx, ok);
    const t = await responseTargets(cairoLead.ctx);
    expect(t.P1).toEqual({ respondHours: 2, resolveDays: 1 });
    expect(t.P3).toEqual({ respondHours: 24, resolveDays: 10 });
  });
});
