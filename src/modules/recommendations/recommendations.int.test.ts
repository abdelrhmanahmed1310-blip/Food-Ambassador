import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  addTask,
  completeRecommendation,
  completeTask,
  createRecommendation,
  decideRecommendation,
  getRecommendation,
  inbox,
  listRecommendations,
  verifyEffectiveness,
} from "./service";

/** Recommendations and the Tasks & Approvals inbox (ADR-323). */

let owner: TenantContext;
let admin: TenantContext;
let cashier: TenantContext;
let other: TenantContext;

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

const rec = (ownerUserId: string) => ({
  issue: "Food cost rose",
  evidence: "Food cost 34% in November against 30% in October",
  evidencePath: "finance/pnl",
  businessImpact: "About 4 points of margin",
  risk: "HIGH",
  rootCause: "Dairy prices",
  rootCauseHypothesis: "on",
  action: "Re-cost the top ten dishes",
  ownerUserId,
  dueOn: "2099-01-31",
  estimatedBenefit: "4000",
  currency: "SAR",
  successKpi: "Food cost below 31% for two months",
});

beforeAll(async () => {
  ({ ctx: owner } = await createTenant("recs", { baseCurrency: "SAR" }));
  admin = (await addMember(owner, "admin", {}, "recs-admin")).ctx;
  cashier = (await addMember(owner, "cashier", {}, "recs-cashier")).ctx;
  ({ ctx: other } = await createTenant("recs-other"));
});

describe("Recommendations (ADR-323)", () => {
  it("runs from proposal through approval, tasks and an effectiveness check, each by the right person", async () => {
    const { id, number } = await createRecommendation(owner, rec(admin.userId));
    expect(number).toMatch(/^REC-/);
    // The admin is told it needs approval; the author decides nothing on their own.
    expect((await inbox(admin)).toDecide.map((r) => r.id)).toContain(id);
    expect((await inbox(owner)).toDecide.map((r) => r.id)).not.toContain(id);
    await expectRule(
      decideRecommendation(owner, id, { decision: "APPROVED", note: "ok" }),
      "REC_SELF_APPROVAL",
    );
    await expectRule(
      addTask(admin, id, { title: "x", ownerUserId: admin.userId, dueOn: "2099-01-01" }),
      "REC_NOT_APPROVED",
    );
    await decideRecommendation(admin, id, { decision: "APPROVED", note: "Worth doing" });
    await expectRule(
      decideRecommendation(admin, id, { decision: "REJECTED", note: "no" }),
      "REC_DECIDED",
    );

    // The responsible person sees it, adds a task for the cashier, who sees it in their inbox.
    expect((await inbox(admin)).toImplement.map((r) => r.id)).toContain(id);
    await addTask(admin, id, {
      title: "Re-cost burgers",
      ownerUserId: cashier.userId,
      dueOn: "2099-01-10",
    });
    const box = await inbox(cashier);
    expect(box.tasks.map((t) => t.title)).toEqual(["Re-cost burgers"]);
    // The cashier sees the recommendation they work on, not the list.
    expect((await getRecommendation(cashier, id)).recommendation.issue).toBe("Food cost rose");
    await expect(listRecommendations(cashier)).rejects.toThrow();

    await expectRule(completeRecommendation(admin, id), "TASKS_OPEN");
    await completeTask(cashier, box.tasks[0].id);
    await expectRule(completeTask(cashier, box.tasks[0].id), "TASK_DONE");
    await expectRule(
      verifyEffectiveness(owner, id, { effective: "EFFECTIVE", note: "x" }),
      "REC_NOT_DONE",
    );
    await completeRecommendation(admin, id);

    // The responsible person does not check their own work; the owner does.
    expect((await inbox(owner)).toVerify.map((r) => r.id)).toContain(id);
    expect((await inbox(admin)).toVerify.map((r) => r.id)).not.toContain(id);
    await expectRule(
      verifyEffectiveness(admin, id, { effective: "EFFECTIVE", note: "x" }),
      "REC_SELF_VERIFICATION",
    );
    await verifyEffectiveness(owner, id, {
      effective: "NOT_EFFECTIVE",
      note: "Food cost still 33%",
      kpiResult: "33%",
    });
    const r = await getRecommendation(owner, id);
    expect(r.stage).toBe("NOT_EFFECTIVE");
    expect(r.recommendation.evidenceLinks).toEqual([{ label: "finance/pnl", path: "finance/pnl" }]);
    expect(r.recommendation.rootCauseHypothesis).toBe(true);
  });

  it("refuses an owner from outside the organization, and the database holds the approval rule", async () => {
    await expectRule(createRecommendation(owner, rec(other.userId)), "OWNER_NOT_MEMBER");
    const { id } = await createRecommendation(owner, rec(admin.userId));
    await expect(
      withTenantTx(owner.organizationId, (tx) =>
        tx.recommendation.update({
          where: { id },
          data: {
            approvalStatus: "APPROVED",
            decidedAt: new Date(),
            decidedByUserId: owner.userId,
          },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantTx(owner.organizationId, (tx) =>
        tx.recommendation.update({ where: { id }, data: { implementationStatus: "IN_PROGRESS" } }),
      ),
    ).rejects.toThrow();
  });

  it("keeps each organization's recommendations to itself, and only managers propose", async () => {
    const { id } = await createRecommendation(owner, rec(admin.userId));
    await expect(getRecommendation(other, id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listRecommendations(other)).toEqual([]);
    await expect(createRecommendation(cashier, rec(cashier.userId))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
