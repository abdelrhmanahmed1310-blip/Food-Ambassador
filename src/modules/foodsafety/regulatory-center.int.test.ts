import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  closeComplianceAction,
  createComplianceAction,
  regulatoryCenter,
} from "./regulatory-center";
import {
  createRequirement,
  retireRequirement,
  updateRequirement,
  verifyRequirement,
} from "./requirements";

/** Regulatory Intelligence Center (ADR-317). */

let ctx: TenantContext;
let second: TenantContext;
let cashier: TenantContext;
let reqId: string;

const base = {
  code: "eg-hyg-01",
  jurisdiction: "eg",
  authority: "Example Food Authority",
  category: "HYGIENE",
  title: "Hand washing stations",
  requirementText: "Hand washing stations must be available in food areas.",
  sourceTitle: "Example hygiene regulation",
  sourceReference: "Art. 9",
  effectiveOn: "2026-01-01",
  limitations: "Does not cover mobile kiosks.",
};

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string; reason?: string } };
    expect(err.details?.rule ?? err.details?.reason ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("regcenter"));
  second = (await addMember(ctx, "food_safety", {}, "regcenter-fs")).ctx;
  cashier = (await addMember(ctx, "cashier", {}, "regcenter-cashier")).ctx;
  await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT", country: "SA" });
});

describe("Regulatory Intelligence Center (ADR-317)", () => {
  it("names jurisdictions in scope with nothing recorded, without filling the gap", async () => {
    const c = await regulatoryCenter(ctx);
    expect(c.scope).toEqual(["SA", "GCC"]);
    expect(c.gaps.map((g) => [g.gap, g.jurisdiction])).toEqual([
      ["JURISDICTION_EMPTY", "SA"],
      ["JURISDICTION_EMPTY", "GCC"],
    ]);
    expect(c.results).toEqual([]);
  });

  it("keeps the effective date and limitations, and finds the requirement by them", async () => {
    reqId = (await createRequirement(ctx, base)).id;
    const c = await regulatoryCenter(ctx, { q: "kiosks" });
    expect(c.results).toEqual([
      expect.objectContaining({
        code: "EG-HYG-01",
        jurisdiction: "EG",
        effectiveOn: "2026-01-01",
        limitations: "Does not cover mobile kiosks.",
        state: "DRAFT",
      }),
    ]);
    expect((await regulatoryCenter(ctx, { q: "kiosks", jurisdiction: "SA" })).results).toEqual([]);
    expect(c.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ gap: "NOT_VERIFIED", jurisdiction: "EG" }),
      ]),
    );
    // A coverage row appears for a jurisdiction outside the scope once it has requirements.
    expect(c.coverage.find((x) => x.jurisdiction === "EG")).toMatchObject({
      inScope: false,
      drafts: 1,
    });
  });

  it("plans actions on gaps, notifies the owner, and closes them with a note", async () => {
    const due = addDays(businessDate(ctx.timeZone), 7);
    await expectRule(
      createComplianceAction(ctx, {
        jurisdiction: "SA",
        gap: "JURISDICTION_EMPTY",
        title: "Enter SA requirements",
        dueOn: addDays(businessDate(ctx.timeZone), -1),
      }),
      "ACTION_DUE_IN_PAST",
    );
    await expectRule(
      createComplianceAction(ctx, {
        jurisdiction: "SA",
        gap: "JURISDICTION_EMPTY",
        title: "Enter SA requirements",
        ownerUserId: cashier.userId,
        dueOn: due,
      }),
      "ACTION_OWNER_INVALID",
    );
    const { id } = await createComplianceAction(ctx, {
      jurisdiction: "SA",
      gap: "JURISDICTION_EMPTY",
      title: "Enter SA requirements",
      ownerUserId: second.userId,
      dueOn: due,
    });
    const note = await getDb().notification.findFirst({
      where: {
        organizationId: ctx.organizationId,
        userId: second.userId,
        kind: "COMPLIANCE_ACTION_ASSIGNED",
      },
    });
    expect(note).not.toBeNull();
    let c = await regulatoryCenter(ctx);
    // The gap now points to its action instead of offering a new one.
    expect(
      c.gaps.find((g) => g.gap === "JURISDICTION_EMPTY" && g.jurisdiction === "SA")?.action,
    ).toBe(id);
    expect(c.actions[0]).toMatchObject({
      title: "Enter SA requirements",
      status: "OPEN",
      overdue: false,
    });
    await expect(closeComplianceAction(ctx, id, { outcome: "DONE" })).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
    });
    await closeComplianceAction(ctx, id, { outcome: "DONE", note: "Entered 3 requirements" });
    await expectRule(
      closeComplianceAction(ctx, id, { outcome: "DONE", note: "again" }),
      "ACTION_CLOSED",
    );
    c = await regulatoryCenter(ctx);
    expect(c.actions[0]).toMatchObject({ status: "DONE", outcomeNote: "Entered 3 requirements" });
    await expect(
      createComplianceAction(cashier, { jurisdiction: "SA", gap: "OTHER", title: "x", dueOn: due }),
    ).rejects.toThrow();
  });

  it("tells other managers when a verified requirement changes or is retired", async () => {
    await verifyRequirement(second, reqId, {
      note: "Checked against Art. 9",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 300),
    });
    // Verified with no control linked: a gap.
    expect((await regulatoryCenter(ctx)).gaps).toEqual(
      expect.arrayContaining([expect.objectContaining({ gap: "NO_CONTROL", jurisdiction: "EG" })]),
    );
    await updateRequirement(ctx, reqId, {
      ...base,
      limitations: "Does not cover kiosks or trucks.",
    });
    const changed = await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "REQUIREMENT_CHANGED" },
    });
    expect(changed.map((n) => n.userId)).toEqual([second.userId]);
    // Changing the limitations means it must be verified again.
    expect((await regulatoryCenter(ctx, { q: "trucks" })).results[0]).toMatchObject({
      state: "DRAFT",
    });
    await verifyRequirement(second, reqId, {
      note: "Rechecked",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 300),
    });
    await retireRequirement(ctx, reqId, { reason: "Replaced by a new regulation" });
    expect(
      await getDb().notification.count({
        where: { organizationId: ctx.organizationId, kind: "REQUIREMENT_CHANGED" },
      }),
    ).toBe(2);
    const c = await regulatoryCenter(ctx);
    expect(c.changes.map((x) => x.action)).toEqual(
      expect.arrayContaining(["retired", "verified", "updated", "created"]),
    );
  });

  it("is for people who see food safety", async () => {
    await expect(regulatoryCenter(cashier)).rejects.toThrow();
  });
});
