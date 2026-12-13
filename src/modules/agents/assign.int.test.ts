import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { agentActivity } from "./activity";
import { assignProposal } from "./assign";
import { assignProposals } from "./bulk";
import { escalateWaitingProposals } from "./escalate";
import { listProposals, updateAgent } from "./service";

/** Handing a proposal to a teammate (ADR-224). */

let ctx: TenantContext;
let jedA: TenantContext;
let jedB: TenantContext;
let ruh: TenantContext;
let ruhBranch: string;
const ids: Record<string, string> = {};
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-assign", { timeZone: "UTC" }));
  const jed = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" })).id;
  const ruhId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" })).id;
  ruhBranch = ruhId;
  const member = async (branchId: string, label: string) =>
    (await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId }, label)).ctx;
  jedA = await member(jed, "assign-jed-a");
  jedB = await member(jed, "assign-jed-b");
  ruh = await member(ruhId, "assign-ruh");
  await updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { escalateAfterHours: 24 },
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
      finishedAt: hoursAgo(40),
    },
  });
  const proposal = async (key: string, createdAt: Date, extra: object = {}) => {
    ids[key] = (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title: key,
          branchId: jed,
          createdAt,
          ...extra,
        },
      })
    ).id;
  };
  await proposal("Old one", hoursAgo(30));
  await proposal("Fresh one", hoursAgo(1));
  await proposal("Decided", hoursAgo(1), { status: "REJECTED", decidedAt: new Date() });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const notices = (userId: string, kind: string) =>
  getDb().notification.findMany({
    where: { organizationId: ctx.organizationId, userId, kind },
    select: { params: true, link: true },
  });

describe("handing a proposal to a teammate (ADR-224)", () => {
  it("only by a decider, only to someone who could decide it, only while open", async () => {
    await expectAppError(assignProposal(ruh, ids["Old one"], { userId: jedA.userId }), "FORBIDDEN");
    await expectAppError(
      assignProposal(ctx, ids["Old one"], { userId: ruh.userId }),
      "BUSINESS_RULE_VIOLATION",
    );
    await expectAppError(
      assignProposal(ctx, ids.Decided, { userId: jedA.userId }),
      "BUSINESS_RULE_VIOLATION",
    );
  });

  it("tells the teammate, shows it under For me, and keeps reminders to them", async () => {
    await assignProposal(ctx, ids["Old one"], { userId: jedA.userId });
    expect(await notices(jedA.userId, "AGENT_PROPOSAL_ASSIGNED")).toEqual([
      {
        params: { agent: "FOOD_SAFETY", title: "Old one" },
        link: "/agents/inbox?status=OPEN&mine=1",
      },
    ]);
    const mine = await listProposals(jedA, { status: "OPEN", mine: true });
    expect(mine.items.map((p) => p.title)).toEqual(["Old one"]);
    expect(mine.filter.mine).toBe(true);
    // The other manager still sees and may decide it, marked with the teammate's name.
    const theirs = await listProposals(jedB, { status: "OPEN" });
    const old = theirs.items.find((p) => p.title === "Old one")!;
    expect(theirs.assignees[old.assignedToUserId!]).toBeTruthy();

    // Past its 24 hours: only the teammate is reminded, not every decider.
    await escalateWaitingProposals();
    expect(await notices(jedA.userId, "AGENT_PROPOSALS_WAITING_DAILY")).toHaveLength(1);
    expect(await notices(jedB.userId, "AGENT_PROPOSALS_WAITING_DAILY")).toHaveLength(0);
    expect(await notices(ctx.userId, "AGENT_PROPOSALS_WAITING_DAILY")).toHaveLength(0);

    const activity = await agentActivity(jedA, {});
    expect(
      activity.events.filter((e) => e.type === "ASSIGNED").map((e) => [e.title, e.params.to]),
    ).toEqual([["Old one", "you"]]);
  });

  it("can be handed back to no one", async () => {
    const r = await assignProposal(jedA, ids["Old one"], { userId: "" });
    expect(r.assignedToUserId).toBeNull();
    expect((await listProposals(jedA, { status: "OPEN", mine: true })).items).toEqual([]);
  });
});

describe("handing several on together (ADR-226)", () => {
  it("hands each to the teammate on its own; one they can't decide is listed", async () => {
    const db = getDb();
    const old = await db.agentProposal.findUniqueOrThrow({ where: { id: ids["Old one"] } });
    const make = async (title: string, branchId: string) =>
      (
        await db.agentProposal.create({
          data: {
            organizationId: ctx.organizationId,
            agentId: old.agentId,
            runId: old.runId,
            kind: "RAISE_NC",
            title,
            branchId,
          },
        })
      ).id;
    const a = await make("Bulk A", old.branchId!);
    const b = await make("Bulk B", old.branchId!);
    const r1 = await make("Bulk Riyadh", ruhBranch);

    await expectAppError(
      assignProposals(ctx, { ids: [a, b], userId: "nope" }),
      "VALIDATION_FAILED",
    );
    const r = await assignProposals(ctx, { ids: [a, b, r1], userId: jedB.userId });
    expect(r.handed).toEqual([a, b]);
    expect(r.failed.map((f) => [f.title, f.code])).toEqual([
      ["Bulk Riyadh", "BUSINESS_RULE_VIOLATION"],
    ]);
    const mine = await listProposals(jedB, { status: "OPEN", mine: true });
    expect(mine.items.map((p) => p.title).sort()).toEqual(["Bulk A", "Bulk B"]);
    expect(await notices(jedB.userId, "AGENT_PROPOSAL_ASSIGNED")).toHaveLength(2);
  });
});
