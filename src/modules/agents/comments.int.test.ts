import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentActivity } from "./activity";
import { agentsBriefing } from "./briefing";
import {
  addProposalComment,
  decideProposal,
  listProposals,
  MAX_COMMENTS,
  updateAgent,
} from "./service";

/** Notes on agent proposals (ADR-194). */

let ctx: TenantContext;
let inspector: TenantContext;
let jedProposal: string;
let ruhProposal: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("proposal-comments"));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruh = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  inspector = (
    await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: jed }, "comments-fs")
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
  const proposal = (title: string, branchId: string) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId: agent.id,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId,
      },
    });
  jedProposal = (await proposal("Expired milk at Jeddah", jed)).id;
  ruhProposal = (await proposal("Expired cream at Riyadh", ruh)).id;
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("notes on agent proposals (ADR-194)", () => {
  it("lets whoever could decide leave notes, shown in the inbox, activity and briefing", async () => {
    await addProposalComment(inspector, jedProposal, {
      text: "  Checking with the kitchen — call me on +966 50 123 4567  ",
    });
    await addProposalComment(ctx, jedProposal, { text: "Thanks, waiting for you." });
    const open = await listProposals(ctx);
    const p = open.items.find((x) => x.id === jedProposal)!;
    expect(p.comments.map((c) => c.text)).toEqual([
      expect.stringMatching(/^Checking with the kitchen — call me on /),
      "Thanks, waiting for you.",
    ]);
    // Phone numbers are removed.
    expect(p.comments[0].text).not.toContain("123 4567");
    expect(p.comments[0].user.name).toBeTruthy();

    const activity = await agentActivity(ctx, { type: "COMMENTED" });
    expect(activity.events.map((e) => [e.title, e.params.note])).toEqual([
      ["Expired milk at Jeddah", "Thanks, waiting for you."],
      ["Expired milk at Jeddah", expect.stringMatching(/^Checking/)],
    ]);
    const brief = await agentsBriefing(ctx);
    expect(brief.needsYou.oldest.find((x) => x.title === "Expired milk at Jeddah")).toMatchObject({
      notes: 2,
      lastNote: "Thanks, waiting for you.",
    });
    // Audited without the text.
    const audits = await getDb().auditEvent.findMany({
      where: { organizationId: ctx.organizationId, action: "agent.proposal_commented" },
    });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain("kitchen");
  });

  it("keeps notes to those who could decide, open proposals only, and never edited", async () => {
    // The Jeddah inspector cannot see or note Riyadh's proposal, nor its notes in the timeline.
    await expectAppError(addProposalComment(inspector, ruhProposal, { text: "Hi" }), "NOT_FOUND");
    await addProposalComment(ctx, ruhProposal, { text: "Riyadh only" });
    const seen = await agentActivity(inspector, { type: "COMMENTED" });
    expect(seen.events.some((e) => e.params.note === "Riyadh only")).toBe(false);
    await expectAppError(
      addProposalComment(ctx, ruhProposal, { text: "   " }),
      "VALIDATION_FAILED",
    );
    await expectAppError(
      addProposalComment(ctx, ruhProposal, { text: "x".repeat(501) }),
      "VALIDATION_FAILED",
    );
    await decideProposal(ctx, ruhProposal, { decision: "REJECT", reason: "ALREADY_DONE" });
    await expectAppError(
      addProposalComment(ctx, ruhProposal, { text: "Too late" }),
      "BUSINESS_RULE_VIOLATION",
    );
    // The app may not change or delete a note.
    const note = await getDb().agentProposalComment.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, proposalId: ruhProposal },
    });
    const { withTenantTx } = await import("@/server/db/transactions");
    await expect(
      withTenantTx(ctx.organizationId, (tx) =>
        tx.agentProposalComment.update({ where: { id: note.id }, data: { text: "changed" } }),
      ),
    ).rejects.toThrow();
    expect(MAX_COMMENTS).toBe(30);
  });
});
