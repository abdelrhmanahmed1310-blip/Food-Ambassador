import { beforeAll, describe, expect, it } from "vitest";
import { createSupplier } from "@/modules/procurement/suppliers";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { raiseNonConformance } from "./nonconformances";
import { listAudits, planAudit } from "./quality";
import {
  alertOverdueScars,
  cancelScar,
  closeScar,
  getScar,
  listScars,
  raiseScar,
  recordScarResponse,
  sendBackScar,
} from "./scar";

/** Supplier corrective action requests and supplier audits (ADR-308). */

let ctx: TenantContext;
let lead: TenantContext;
let cairo: string;
let farm: string;
let other: string;
const today = () => businessDate(ctx.timeZone);

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("scar"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  farm = (await createSupplier(ctx, { code: "FARM", name: "Green Farm" })).id;
  other = (await createSupplier(ctx, { code: "MILL", name: "Mill Co" })).id;
  lead = (await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo })).ctx;
});

describe("supplier corrective action requests (ADR-308)", () => {
  it("raises from a non-conformance, records the answer, sends it back, and a second person closes it", async () => {
    const nc = await raiseNonConformance(ctx, {
      branchId: cairo,
      title: "Chicken received at 9 °C",
      description: "Delivery rejected",
      severity: "HIGH",
    });
    const s = await raiseScar(lead, {
      supplierId: farm,
      source: "NON_CONFORMANCE",
      nonConformanceId: nc.id,
      title: "Warm chicken delivery",
      description: "Two deliveries above the agreed temperature",
      responseDueOn: addDays(today(), 7),
    });
    expect(s.number).toMatch(/^SCAR-\d{4}-\d{6}$/);
    await recordScarResponse(lead, s.id, {
      rootCause: "Van fridge unit failing",
      correctiveAction: "Unit replaced",
    });
    await sendBackScar(ctx, s.id, {
      reason: "Show the logger record",
      responseDueOn: addDays(today(), 3),
    });
    let view = await getScar(ctx, s.id);
    expect(view.scar).toMatchObject({ status: "OPEN", rootCause: null });
    await recordScarResponse(lead, s.id, {
      rootCause: "Van fridge unit failing",
      correctiveAction: "Unit replaced; logger record attached",
      preventiveAction: "Monthly van checks",
    });
    // The person who recorded the answer cannot verify it.
    await expectRule(closeScar(lead, s.id, { note: "Fine" }), "SELF_VERIFICATION_NOT_ALLOWED");
    await closeScar(ctx, s.id, { note: "Three deliveries since at 3 °C" });
    view = await getScar(ctx, s.id);
    expect(view.scar).toMatchObject({ status: "CLOSED", closedByUserId: ctx.userId });
    expect(view.scar.nonConformance?.id).toBe(nc.id);
    await expectRule(
      recordScarResponse(ctx, s.id, { rootCause: "x", correctiveAction: "y" }),
      "SCAR_STATUS",
    );
  });

  it("checks dates, access and links; flags and tells overdue requests once", async () => {
    const base = {
      supplierId: farm,
      source: "OTHER",
      title: "Labels missing",
      description: "No lot codes",
      responseDueOn: today(),
    };
    await expectRule(
      raiseScar(ctx, { ...base, responseDueOn: addDays(today(), -1) }),
      "SCAR_DUE_IN_PAST",
    );
    const cashier = await addMember(ctx, "cashier", { scopeType: "BRANCH", branchId: cairo });
    await expectRule(raiseScar(cashier.ctx, base), "FORBIDDEN");
    const s = await raiseScar(ctx, base);
    await getDb().supplierCorrectiveRequest.update({
      where: { id: s.id },
      data: { responseDueOn: new Date(`${addDays(today(), -2)}T00:00:00Z`) },
    });
    expect(
      (await listScars(ctx, { supplierId: farm, open: true })).find((x) => x.id === s.id)!.overdue,
    ).toBe(true);
    await alertOverdueScars();
    await alertOverdueScars();
    const told = await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "SCAR_OVERDUE", entityId: s.id },
    });
    expect(told.map((n) => n.userId)).toEqual([ctx.userId]);
    await cancelScar(ctx, s.id, { note: "Raised in error" });
    expect((await getScar(ctx, s.id)).scar.status).toBe("CANCELLED");
  });

  it("plans a supplier audit, and a SCAR from it must name the same supplier", async () => {
    const a = await planAudit(ctx, {
      branchId: cairo,
      type: "EXTERNAL",
      auditor: "QA lead",
      scope: "Supplier site visit",
      plannedOn: today(),
      supplierId: farm,
    });
    expect((await listAudits(ctx, { supplierId: farm })).map((x) => x.id)).toEqual([a.id]);
    await expectRule(
      raiseScar(ctx, {
        supplierId: other,
        source: "AUDIT",
        auditId: a.id,
        title: "x",
        description: "y",
        responseDueOn: today(),
      }),
      "SCAR_AUDIT_OTHER_SUPPLIER",
    );
    const s = await raiseScar(ctx, {
      supplierId: farm,
      source: "AUDIT",
      auditId: a.id,
      title: "Pest proofing gaps",
      description: "Doors to the yard left open",
      responseDueOn: addDays(today(), 14),
    });
    expect((await getScar(ctx, s.id)).scar.audit?.id).toBe(a.id);
  });
});
