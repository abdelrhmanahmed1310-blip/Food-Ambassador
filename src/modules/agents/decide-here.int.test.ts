import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { assignProposal } from "./assign";
import { decidableProposals, decideProposal, updateAgent } from "./service";

/** Deciding an agent proposal from its notification (ADR-247). */

let ctx: TenantContext;
let open: string;
let other: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("decide-here", { timeZone: "UTC" }));
  await updateAgent(ctx, "MASTER_DATA", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "MASTER_DATA" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
      findings: [],
    },
  });
  const proposal = (title: string) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "DATA_FIX",
        title,
        detail: { issue: "DUPLICATES", products: [] },
      },
    });
  open = (await proposal("RICE-A · RICE-B")).id;
  other = (await proposal("OIL · OIL-2")).id;
});

describe("decide from a notification", () => {
  it("offers only open proposals the person may decide", async () => {
    expect([...(await decidableProposals(ctx, [open, other])).keys()].sort()).toEqual(
      [open, other].sort(),
    );
    // An analyst reads the catalog but doesn't keep it.
    const analyst = (await addMember(ctx, "analyst", {}, "dh-analyst")).ctx;
    expect((await decidableProposals(analyst, [open])).size).toBe(0);
    await decideProposal(ctx, other, { decision: "APPROVE" });
    expect([...(await decidableProposals(ctx, [open, other])).keys()]).toEqual([open]);
    expect((await decidableProposals(ctx, [])).size).toBe(0);
  });

  it("points a hand-on notification at its proposal", async () => {
    const admin = await addMember(ctx, "admin", {}, "dh-admin");
    await assignProposal(ctx, open, { userId: admin.user.id });
    const n = await getDb().notification.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        userId: admin.user.id,
        kind: "AGENT_PROPOSAL_ASSIGNED",
      },
    });
    expect(n).toMatchObject({ entityType: "agent_proposal", entityId: open });
    expect((await decidableProposals(admin.ctx, [n.entityId!])).has(open)).toBe(true);
  });
});
