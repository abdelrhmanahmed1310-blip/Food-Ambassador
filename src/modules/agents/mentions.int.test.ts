import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { addProposalComment, listProposals, mentionableFor, updateAgent } from "./service";

/** Asking a teammate in a note (ADR-196). */

let ctx: TenantContext;
let jedInspector: TenantContext;
let ruhInspector: TenantContext;
let proposalId: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("note-mentions"));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  jedInspector = (
    await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: jed }, "mention-jed")
  ).ctx;
  ruhInspector = (
    await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: ruh }, "mention-ruh")
  ).ctx;
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: {},
  });
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: new Date(),
    },
  });
  proposalId = (
    await db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title: "Expired milk at Jeddah",
        branchId: jed,
      },
    })
  ).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("asking a teammate in a note (ADR-196)", () => {
  it("offers only others who could decide, and notifies the one asked", async () => {
    const who = (await mentionableFor(ctx, [proposalId])).get(proposalId)!;
    // The Jeddah inspector could decide it; Riyadh's could not; the writer is not offered.
    expect(who.map((m) => m.userId)).toContain(jedInspector.userId);
    expect(who.map((m) => m.userId)).not.toContain(ruhInspector.userId);
    expect(who.map((m) => m.userId)).not.toContain(ctx.userId);

    await addProposalComment(ctx, proposalId, {
      text: "Can you check the fridge?",
      mentionUserId: jedInspector.userId,
    });
    const n = await getDb().notification.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        userId: jedInspector.userId,
        kind: "AGENT_NOTE_MENTION",
      },
    });
    expect(n.params).toEqual({ title: "Expired milk at Jeddah" });
    expect(n.link).toBe("/agents/inbox?status=OPEN");
    const p = (await listProposals(jedInspector)).items.find((x) => x.id === proposalId)!;
    expect(p.comments[0]).toMatchObject({
      mentionedUserId: jedInspector.userId,
      mentioned: { name: expect.any(String) },
    });
  });

  it("refuses someone who could not decide it, or the writer", async () => {
    await expectAppError(
      addProposalComment(ctx, proposalId, { text: "Riyadh?", mentionUserId: ruhInspector.userId }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      addProposalComment(jedInspector, proposalId, {
        text: "Me?",
        mentionUserId: jedInspector.userId,
      }),
      "BUSINESS_RULE_VIOLATION",
    );
    // Nothing was stored for the refused notes, and no notification went to Riyadh.
    expect(
      await getDb().agentProposalComment.count({
        where: { organizationId: ctx.organizationId, proposalId },
      }),
    ).toBe(1);
    expect(
      await getDb().notification.count({
        where: { organizationId: ctx.organizationId, userId: ruhInspector.userId },
      }),
    ).toBe(0);
    // A note without anyone asked still works.
    await addProposalComment(jedInspector, proposalId, { text: "On it.", mentionUserId: "" });
  });
});
