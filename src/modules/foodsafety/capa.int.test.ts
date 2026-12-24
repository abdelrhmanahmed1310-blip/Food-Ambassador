import { beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  addCorrectiveAction,
  approveClosure,
  closeNonConformance,
  completeAction,
  getNonConformance,
  raiseNonConformance,
  recordContainment,
  recordEffectiveness,
  recordRootCauseAnalysis,
  requestClosure,
  returnClosure,
  verifyAction,
} from "./nonconformances";

/** The CAPA record (ADR-302). */

let ctx: TenantContext;
let lead: TenantContext;
let cairo: string;

/** A business rule refused the call, by its rule code. */
async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(`${err.code}:${err.details?.rule}`).toBe(`BUSINESS_RULE_VIOLATION:${rule}`);
    return;
  }
  throw new Error(`Expected rule ${rule}`);
}

/** Add an action, done by one person and verified by the other. */
async function verified(ncId: string, kind: "CORRECTIVE" | "PREVENTIVE", what: string) {
  await addCorrectiveAction(ctx, ncId, { description: what, kind });
  const a = await getDb().correctiveAction.findFirstOrThrow({
    where: { nonConformanceId: ncId, description: what },
  });
  await completeAction(ctx, ncId, a.id, { note: "Done" });
  await verifyAction(lead, ncId, a.id, { note: "Checked" });
}

beforeAll(async () => {
  ({ ctx } = await createTenant("capa"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  lead = (await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo })).ctx;
});

describe("CAPA record (ADR-302)", () => {
  it("closes a P1 only with the full record and a second person's approval", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Walk-in at 9 °C",
      description: "Door left open overnight",
      severity: "CRITICAL",
    });
    await recordContainment(ctx, nc.id, {
      containment: "Stock moved to the spare fridge and held",
    });
    let n = await getNonConformance(ctx, nc.id);
    // Containing it is the response (ADR-301).
    expect(n.status).toBe("INVESTIGATING");
    expect(n.blockers).toEqual([
      "NO_ACTIONS_VERIFIED",
      "NO_ROOT_CAUSE",
      "NO_PREVENTIVE_ACTION",
      "EFFECTIVENESS_NOT_CONFIRMED",
    ]);
    await recordRootCauseAnalysis(ctx, nc.id, {
      method: "FIVE_WHYS",
      rootCause: "The door closer was broken and not on the maintenance plan",
      whys: ["Fridge warm", "Door open", "Closer broken", "Not maintained", ""],
    });
    await verified(nc.id, "CORRECTIVE", "Replace the door closer");
    await expectRule(closeNonConformance(ctx, nc.id, { note: "Fixed" }), "NC_CAPA_INCOMPLETE");
    await verified(nc.id, "PREVENTIVE", "Add door closers to the monthly maintenance plan");
    // It didn't work: back to investigation.
    await recordEffectiveness(ctx, nc.id, { result: "NOT_EFFECTIVE", note: "Warm again on day 2" });
    n = await getNonConformance(ctx, nc.id);
    expect(n.status).toBe("INVESTIGATING");
    expect(n.blockers).toEqual(["EFFECTIVENESS_NOT_CONFIRMED"]);
    await recordEffectiveness(ctx, nc.id, { result: "EFFECTIVE", note: "Two weeks within limits" });
    n = await getNonConformance(ctx, nc.id);
    expect(n.blockers).toEqual([]);
    expect(n.rcaMethod).toBe("FIVE_WHYS");
    expect(n.rcaDetail).toEqual({
      whys: ["Fridge warm", "Door open", "Closer broken", "Not maintained"],
    });
    // Never closed directly, and never by the person who asked.
    await expectRule(
      closeNonConformance(ctx, nc.id, { note: "Done" }),
      "NC_CLOSURE_NEEDS_APPROVAL",
    );
    await requestClosure(ctx, nc.id, { note: "Record complete" });
    const told = await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "NC_CLOSURE_REQUESTED", entityId: nc.id },
    });
    expect(told.map((x) => x.userId)).toEqual([lead.userId]);
    await expectRule(approveClosure(ctx, nc.id, { note: "Ok" }), "SELF_APPROVAL_NOT_ALLOWED");
    // Sent back, then asked again.
    await returnClosure(lead, nc.id, { note: "Attach the maintenance plan first" });
    expect((await getNonConformance(ctx, nc.id)).closureRequestedAt).toBeNull();
    await requestClosure(ctx, nc.id, { note: "Plan attached" });
    await approveClosure(lead, nc.id, { note: "Approved" });
    n = await getNonConformance(ctx, nc.id);
    expect(n.status).toBe("CLOSED");
    expect(n.closedByUserId).toBe(lead.userId);
  });

  it("a new action voids the effectiveness check and the closure request", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Allergen mislabel",
      description: "Sesame missing from the label",
      severity: "CRITICAL",
    });
    await recordContainment(ctx, nc.id, { containment: "Batch held" });
    await recordRootCauseAnalysis(ctx, nc.id, {
      method: "FISHBONE",
      rootCause: "Recipe changed without a label review",
      causes: { METHOD: "No label review step", PEOPLE: "" },
    });
    await expectRule(
      recordEffectiveness(ctx, nc.id, { result: "EFFECTIVE", note: "x" }),
      "EFFECTIVENESS_TOO_EARLY",
    );
    await verified(nc.id, "CORRECTIVE", "Relabel the batch");
    await verified(nc.id, "PREVENTIVE", "Label review on every recipe change");
    await recordEffectiveness(ctx, nc.id, { result: "EFFECTIVE", note: "Labels correct" });
    await requestClosure(ctx, nc.id, { note: "Complete" });
    await addCorrectiveAction(ctx, nc.id, { description: "Retrain the packing team" });
    const n = await getNonConformance(ctx, nc.id);
    expect(n.effectivenessResult).toBeNull();
    expect(n.closureRequestedAt).toBeNull();
    expect(n.actions.at(-1)!.kind).toBe("CORRECTIVE");
    expect(n.blockers).toContain("ACTIONS_NOT_VERIFIED");
  });

  it("below P1 an issue closes as before, the extras optional", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Hand soap empty",
      description: "Front sink",
      severity: "MEDIUM",
    });
    await verified(nc.id, "CORRECTIVE", "Refill");
    await expectRule(requestClosure(ctx, nc.id, { note: "x" }), "NC_CLOSE_DIRECTLY");
    await closeNonConformance(ctx, nc.id, { note: "Refilled" });
    expect((await getNonConformance(ctx, nc.id)).status).toBe("CLOSED");
  });
});
