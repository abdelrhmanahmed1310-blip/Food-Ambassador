import { beforeAll, describe, expect, it } from "vitest";
import { runTool } from "@/modules/assistant/tools";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { createFsDocument } from "./documents";
import {
  createRequirement,
  getRequirement,
  linkRequirement,
  listRequirements,
  requirementSummary,
  retireRequirement,
  unlinkRequirement,
  updateRequirement,
  verifyRequirement,
} from "./requirements";

/** The regulatory requirements library (ADR-310). */

let ctx: TenantContext;
let second: TenantContext;
let reqId: string;
const base = {
  code: "sa-lab-01",
  jurisdiction: "sa",
  authority: "Example Food Authority",
  category: "LABELLING",
  title: "Bilingual labels",
  requirementText: "Labels must carry the listed details in Arabic.",
  sourceTitle: "Example labelling regulation",
  sourceReference: "Art. 4.1",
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
  ({ ctx } = await createTenant("requirements"));
  second = (await addMember(ctx, "food_safety")).ctx;
});

describe("regulatory requirements (ADR-310)", () => {
  it("is entered as a draft by organization-wide managers only, never shown to the assistant as verified", async () => {
    reqId = (await createRequirement(ctx, base)).id;
    await expectRule(createRequirement(ctx, base), "codeTaken");
    const cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
    const lead = (await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo }))
      .ctx;
    await expectRule(createRequirement(lead, { ...base, code: "X" }), "FORBIDDEN");
    expect((await getRequirement(ctx, reqId)).state).toBe("DRAFT");
    const seen = await runTool(ctx, "regulatory_requirements", {});
    expect(seen.ok && seen.output.data).toEqual([]);
  });

  it("is verified by someone other than its author, with a future review date", async () => {
    const due = addDays(businessDate(ctx.timeZone), 365);
    await expectRule(
      verifyRequirement(ctx, reqId, { note: "Read it", reviewDueOn: due }),
      "SELF_VERIFICATION_NOT_ALLOWED",
    );
    await expectRule(
      verifyRequirement(second, reqId, { note: "x", reviewDueOn: businessDate(ctx.timeZone) }),
      "REVIEW_DATE_PAST",
    );
    await verifyRequirement(second, reqId, {
      note: "Checked against the published text",
      reviewDueOn: due,
    });
    const view = await getRequirement(ctx, reqId);
    expect(view.state).toBe("VERIFIED");
    expect(view.requirement.verifiedByUserId).toBe(second.userId);
    const seen = await runTool(ctx, "regulatory_requirements", { category: "LABELLING" });
    expect(seen.ok && seen.output.data).toEqual([
      expect.objectContaining({
        code: "SA-LAB-01",
        jurisdiction: "SA",
        source: "Example labelling regulation, Art. 4.1",
        state: "VERIFIED",
        reviewDueOn: due,
      }),
    ]);
  });

  it("shows verification due after the review date", async () => {
    await getDb().regulatoryRequirement.update({
      where: { id: reqId },
      data: { reviewDueOn: new Date(`${addDays(businessDate(ctx.timeZone), -1)}T00:00:00Z`) },
    });
    expect((await getRequirement(ctx, reqId)).state).toBe("REVIEW_DUE");
    expect((await requirementSummary(ctx)).reviewDue).toBe(1);
  });

  it("goes back to draft when what it says changes, and its editor may not verify it", async () => {
    await updateRequirement(second, reqId, { ...base, title: "Bilingual labels (updated)" });
    const view = await getRequirement(ctx, reqId);
    expect(view.requirement).toMatchObject({
      status: "DRAFT",
      verifiedAt: null,
      createdByUserId: second.userId,
    });
    await expectRule(
      verifyRequirement(second, reqId, {
        note: "x",
        reviewDueOn: addDays(businessDate(ctx.timeZone), 30),
      }),
      "SELF_VERIFICATION_NOT_ALLOWED",
    );
    await verifyRequirement(ctx, reqId, {
      note: "Re-checked",
      reviewDueOn: addDays(businessDate(ctx.timeZone), 30),
    });
  });

  it("links the controls that address it; a verified one with none is a gap; retired ones drop out", async () => {
    expect((await requirementSummary(ctx)).gaps).toBe(1);
    const doc = await createFsDocument(ctx, {
      code: "SOP-LAB",
      title: "Labelling SOP",
      type: "SOP",
      branchId: "",
      content: "How labels are checked before release.",
    });
    await linkRequirement(ctx, reqId, { entityType: "FS_DOCUMENT", entityId: doc.id });
    let view = await getRequirement(ctx, reqId);
    expect(view.links[0].target).toMatchObject({ label: "SOP-LAB — Labelling SOP" });
    expect((await requirementSummary(ctx)).gaps).toBe(0);
    await expectRule(
      linkRequirement(ctx, reqId, { entityType: "HACCP_PLAN", entityId: doc.id }),
      "NOT_FOUND",
    );
    await unlinkRequirement(ctx, reqId, view.links[0].id);
    view = await getRequirement(ctx, reqId);
    expect(view.links).toHaveLength(0);
    await retireRequirement(ctx, reqId, { reason: "Replaced by a newer article" });
    expect(await listRequirements(ctx)).toHaveLength(0);
    await expectRule(updateRequirement(ctx, reqId, base), "REQUIREMENT_RETIRED");
  });
});
