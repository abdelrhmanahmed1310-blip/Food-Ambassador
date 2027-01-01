import { beforeAll, describe, expect, it } from "vitest";
import { listAttachments, uploadAttachment } from "@/modules/attachments/service";
import {
  addTask,
  createRecommendation,
  decideRecommendation,
} from "@/modules/recommendations/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant } from "../../../test/support/factories";
import { askHub, getHubRequest, listHubRequests } from "./hub";
import { getRole, roleDocumentId, roleOfDocumentId } from "./roles-service";

/** Agent role workspaces (ADR-326). */

let owner: TenantContext;
let admin: TenantContext;
let cashier: TenantContext;
let other: TenantContext;
const pdf = new TextEncoder().encode("%PDF-1.4\n% role\n%%EOF\n");

beforeAll(async () => {
  ({ ctx: owner } = await createTenant("workspace"));
  admin = (await addMember(owner, "admin", {}, "ws-admin")).ctx;
  cashier = (await addMember(owner, "cashier", {}, "ws-cashier")).ctx;
  ({ ctx: other } = await createTenant("workspace-other"));
});

describe("Agent role workspaces (ADR-326)", () => {
  it("asks one role from its workspace and keeps the conversation on the role", async () => {
    const { id } = await askHub(owner, { role: "QUALITY", question: "Are audits on track?" });
    const r = await getHubRequest(owner, id);
    expect([r.request.routedBy, r.request.roles]).toEqual(["ROLE", ["QUALITY"]]);
    expect((await listHubRequests(owner, "QUALITY")).map((x) => x.id)).toEqual([id]);
    expect(await listHubRequests(owner, "FINANCE")).toEqual([]);
    // A role the asker cannot see is not asked.
    await expect(askHub(cashier, { role: "FINANCE" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("shows the role's open tasks and when its agents run", async () => {
    const { id } = await createRecommendation(owner, {
      issue: "Food cost rose",
      evidence: "34%",
      businessImpact: "Margin",
      risk: "HIGH",
      action: "Re-cost",
      ownerRole: "FOOD_COST",
      dueOn: "2099-01-31",
      successKpi: "Below 31%",
    });
    await decideRecommendation(admin, id, { decision: "APPROVED", note: "Go" });
    await addTask(owner, id, {
      title: "Re-cost burgers",
      ownerUserId: admin.userId,
      dueOn: "2099-01-10",
    });
    const role = await getRole(admin, "FOOD_COST");
    expect(role.tasks).toEqual([
      expect.objectContaining({ title: "Re-cost burgers", mine: true, dueOn: "2099-01-10" }),
    ]);
    // An agent never set up has no schedule yet: none is shown rather than a default.
    expect(role.agents[0]).toMatchObject({ enabled: false, runHour: null, runDays: [] });
  });

  it("keeps documents per role and organization, for whoever sees the role", async () => {
    const docId = roleDocumentId(owner.organizationId, "QUALITY");
    expect(roleOfDocumentId(owner.organizationId, docId)).toBe("QUALITY");
    expect(roleDocumentId(other.organizationId, "QUALITY")).not.toBe(docId);
    await uploadAttachment(
      owner,
      { entityType: "AGENT_ROLE", entityId: docId },
      { name: "audit-plan.pdf", bytes: pdf },
    );
    expect(
      (await listAttachments(owner, "AGENT_ROLE", docId)).items.map((f) => f.fileName),
    ).toEqual(["audit-plan.pdf"]);
    // Another organization, or someone who cannot see the role, sees nothing.
    await expect(listAttachments(other, "AGENT_ROLE", docId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const finance = roleDocumentId(owner.organizationId, "FINANCE");
    await expect(listAttachments(cashier, "AGENT_ROLE", finance)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
