import { beforeAll, describe, expect, it } from "vitest";
import { createRecommendation } from "@/modules/recommendations/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  addRoleNote,
  archiveRoleNote,
  getRole,
  listRoles,
  saveRoleSettings,
} from "./roles-service";

/** Agent roles (ADR-324). */

let owner: TenantContext;
let admin: TenantContext;
let cashier: TenantContext;
let other: TenantContext;

const rec = (extra: Record<string, string>) => ({
  issue: "Food cost rose",
  evidence: "34% in November",
  businessImpact: "Margin",
  risk: "HIGH",
  action: "Re-cost dishes",
  dueOn: "2099-01-31",
  successKpi: "Below 31%",
  ...extra,
});

beforeAll(async () => {
  ({ ctx: owner } = await createTenant("roles"));
  admin = (await addMember(owner, "admin", {}, "roles-admin")).ctx;
  cashier = (await addMember(owner, "cashier", {}, "roles-cashier")).ctx;
  ({ ctx: other } = await createTenant("roles-other"));
});

describe("Agent roles (ADR-324)", () => {
  it("shows managers all 18 roles, and others only the roles their permissions reach", async () => {
    expect(await listRoles(owner)).toHaveLength(18);
    const seen = (await listRoles(cashier)).map((r) => r.key);
    expect(seen.length).toBeLessThan(18);
    expect(seen).not.toContain("FINANCE");
    await expect(getRole(cashier, "FINANCE")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getRole(owner, "NOT_A_ROLE")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const fc = await getRole(owner, "FOOD_COST");
    expect(fc.agents.map((a) => a.kind)).toEqual(["MENU_MARGIN", "USAGE_VARIANCE"]);
    expect(fc.analysisOnly).toBe(false);
    expect((await getRole(owner, "MARKETING")).analysisOnly).toBe(true);
  });

  it("collects the recommendations a role is responsible for, directly or through its agents", async () => {
    await createRecommendation(owner, rec({ ownerRole: "FOOD_COST" }));
    await createRecommendation(owner, rec({ ownerAgent: "MENU_MARGIN", issue: "Burger margin" }));
    await createRecommendation(owner, rec({ ownerRole: "MARKETING", issue: "Ramadan offer" }));
    expect((await getRole(owner, "FOOD_COST")).recommendations.map((r) => r.issue).sort()).toEqual([
      "Burger margin",
      "Food cost rose",
    ]);
    expect((await listRoles(owner)).find((r) => r.key === "MARKETING")?.openRecommendations).toBe(
      1,
    );
  });

  it("lets managers name, pause and assign a role, and anyone who sees it keep notes", async () => {
    await expect(saveRoleSettings(admin, "FOOD_COST", { name: "x" })).resolves.toBeUndefined();
    await expect(saveRoleSettings(cashier, "FOOD_COST", { name: "x" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      saveRoleSettings(owner, "FOOD_COST", { managerUserId: other.userId, enabled: "on" }),
    ).rejects.toMatchObject({ details: expect.objectContaining({ rule: "OWNER_NOT_MEMBER" }) });
    await saveRoleSettings(owner, "FOOD_COST", {
      name: "Cost Lead",
      mandate: "Keep food cost under 31%",
      managerUserId: admin.userId,
      enabled: "on",
    });
    let r = await getRole(owner, "FOOD_COST");
    expect([r.name, r.manager, r.enabled]).toEqual(["Cost Lead", expect.any(String), true]);

    await addRoleNote(admin, "FOOD_COST", { body: "Dairy contract renews in March" });
    r = await getRole(owner, "FOOD_COST");
    expect(r.notes.map((n) => [n.body, n.canArchive])).toEqual([
      ["Dairy contract renews in March", true],
    ]);
    await archiveRoleNote(owner, r.notes[0].id);
    expect((await getRole(owner, "FOOD_COST")).notes).toEqual([]);
  });

  it("keeps each organization's role settings and notes to itself", async () => {
    await addRoleNote(owner, "QUALITY", { body: "Audit in May" });
    expect((await getRole(other, "QUALITY")).notes).toEqual([]);
    expect((await getRole(other, "FOOD_COST")).name).toBeNull();
  });
});
