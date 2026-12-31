import { beforeAll, describe, expect, it } from "vitest";
import {
  completeRecommendation,
  createRecommendation,
  decideRecommendation,
  verifyEffectiveness,
} from "@/modules/recommendations/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { withTenantTx } from "@/server/db/transactions";
import { addMember, createTenant } from "../../../test/support/factories";
import { askHub, getHubRequest, listHubRequests } from "./hub";
import { addRoleNote, saveRoleSettings } from "./roles-service";

/** Intelligence Hub (ADR-325). */

let owner: TenantContext;
let admin: TenantContext;
let cashier: TenantContext;
let other: TenantContext;

beforeAll(async () => {
  ({ ctx: owner } = await createTenant("hub"));
  admin = (await addMember(owner, "admin", {}, "hub-admin")).ctx;
  cashier = (await addMember(owner, "cashier", {}, "hub-cashier")).ctx;
  ({ ctx: other } = await createTenant("hub-other"));
  // An open menu margin proposal: a record in the food cost controller's area.
  const db = getDb();
  const agent = await db.agent.upsert({
    where: { organizationId_kind: { organizationId: owner.organizationId, kind: "MENU_MARGIN" } },
    create: { organizationId: owner.organizationId, kind: "MENU_MARGIN" },
    update: {},
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: owner.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  await db.agentProposal.create({
    data: {
      organizationId: owner.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind: "PRICE_CHANGE",
      title: "Burger margin below target",
    },
  });
});

describe("Intelligence Hub (ADR-325)", () => {
  it("routes a question to the roles that cover it and reports only what the records show", async () => {
    await addRoleNote(owner, "PROCUREMENT", { body: "Dairy contract renews in March" });
    const { id, number } = await askHub(owner, { question: "Why is food cost above target?" });
    expect(number).toMatch(/^HUB-/);
    const r = await getHubRequest(owner, id);
    expect([r.request.topic, r.request.routedBy, r.request.leadRole]).toEqual([
      "FOOD_COST",
      "KEYWORDS",
      "FOOD_COST",
    ]);
    expect(r.steps.map((s) => s.roleKey)).toEqual([
      "FOOD_COST",
      "PROCUREMENT",
      "CULINARY_MENU",
      "OPERATIONS",
    ]);
    const fc = r.steps[0];
    expect(fc.status).toBe("FOUND");
    expect(fc.findings).toContainEqual(
      expect.objectContaining({
        type: "PROPOSAL",
        basis: "RECORD",
        title: "Burger margin below target",
      }),
    );
    // A note alone is not a finding in the records, and is labelled as provided by a person.
    const proc = r.steps[1];
    expect(proc.status).toBe("NOTHING");
    expect(proc.findings).toEqual([
      { type: "NOTE", basis: "PROVIDED", body: "Dairy contract renews in March" },
    ]);
  });

  it("skips a paused role, and says when nothing is found rather than inventing it", async () => {
    await saveRoleSettings(owner, "FOOD_COST", { enabled: "" });
    const r = await getHubRequest(owner, (await askHub(owner, { topic: "FOOD_COST" })).id);
    expect(r.steps[0].status).toBe("PAUSED");
    expect(r.request.leadRole).toBeNull();
    expect(r.steps.every((s) => s.status !== "FOUND")).toBe(true);
    await saveRoleSettings(owner, "FOOD_COST", { enabled: "on" });
  });

  it("follows its recommendation through, and shows the verified result to the next request on the topic", async () => {
    const first = await askHub(owner, { topic: "FOOD_COST" });
    const { id: recId } = await createRecommendation(owner, {
      issue: "Food cost above target",
      evidence: "Burger margin below target",
      businessImpact: "Margin",
      risk: "HIGH",
      action: "Re-cost the burger",
      ownerUserId: admin.userId,
      dueOn: "2099-01-31",
      successKpi: "Burger margin back to 65%",
      source: "HUB",
      sourceRef: first.number,
    });
    expect((await getHubRequest(owner, first.id)).followUps.map((f) => f.id)).toEqual([recId]);
    await decideRecommendation(admin, recId, { decision: "APPROVED", note: "Go" });
    await completeRecommendation(admin, recId);
    await verifyEffectiveness(owner, recId, {
      effective: "EFFECTIVE",
      note: "Margin 66%",
      kpiResult: "66%",
    });
    const next = await getHubRequest(owner, (await askHub(owner, { topic: "FOOD_COST" })).id);
    expect(next.tried).toEqual([
      expect.objectContaining({ id: recId, stage: "EFFECTIVE", kpiResult: "66%" }),
    ]);
  });

  it("acts within the asker's permissions, keeps requests private to them, and never changes a snapshot", async () => {
    const mine = await askHub(cashier, {});
    const r = await getHubRequest(cashier, mine.id);
    expect(r.steps.map((s) => s.roleKey)).not.toContain("FINANCE");
    expect((await listHubRequests(cashier)).map((x) => x.id)).toEqual([mine.id]);
    await expect(
      getHubRequest(cashier, (await listHubRequests(owner))[1].id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getHubRequest(other, mine.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      withTenantTx(owner.organizationId, (tx) =>
        tx.hubStep.updateMany({ where: { requestId: mine.id }, data: { status: "FOUND" } }),
      ),
    ).rejects.toThrow();
  });
});
