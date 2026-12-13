import { beforeAll, describe, expect, it } from "vitest";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { purgeOldAgentData } from "./retention";
import { setAgentRetention, updateAgent } from "./service";

/** Agent history kept for a chosen period (ADR-257). */

let ctx: TenantContext;
let other: TenantContext;
const now = new Date();
const monthsAgo = (m: number) => new Date(now.getTime() - m * 31 * 86_400_000);

async function seed(c: TenantContext, startedAt: Date, proposalStatus: "APPROVED" | "OPEN") {
  const db = getDb();
  const agent = await db.agent.findFirstOrThrow({
    where: { organizationId: c.organizationId, kind: "DAILY_CLOSE" },
  });
  const run = await db.agentRun.create({
    data: {
      organizationId: c.organizationId,
      agentId: agent.id,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      startedAt,
      finishedAt: startedAt,
      findings: [],
    },
  });
  const p = await db.agentProposal.create({
    data: {
      organizationId: c.organizationId,
      agentId: agent.id,
      runId: run.id,
      kind: "FOLLOW_UP",
      status: proposalStatus,
      title: "Count the drawer",
      detail: { agentKind: "DAILY_CLOSE" },
      ...(proposalStatus === "APPROVED" ? { decidedAt: startedAt, decidedByUserId: c.userId } : {}),
    },
  });
  await db.agentProposalComment.create({
    data: { organizationId: c.organizationId, proposalId: p.id, userId: c.userId, text: "Done" },
  });
  return run.id;
}

let oldDecided: string;
let oldOpen: string;
let recent: string;
let theirsOld: string;

beforeAll(async () => {
  ({ ctx } = await createTenant("agent-retention"));
  ({ ctx: other } = await createTenant("agent-retention-other"));
  for (const c of [ctx, other])
    await updateAgent(c, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
  oldDecided = await seed(ctx, monthsAgo(8), "APPROVED");
  oldOpen = await seed(ctx, monthsAgo(8), "OPEN");
  recent = await seed(ctx, monthsAgo(1), "APPROVED");
  theirsOld = await seed(other, monthsAgo(30), "APPROVED");
});

describe("agent history retention", () => {
  it("is set by settings managers, from the offered periods", async () => {
    await expectAppError(setAgentRetention(ctx, "5"), "VALIDATION_FAILED");
    const analyst = (await addMember(ctx, "analyst", {}, "retention-analyst")).ctx;
    await expectAppError(setAgentRetention(analyst, "6"), "FORBIDDEN");
    await setAgentRetention(ctx, "6");
    expect(
      (await getDb().organization.findUniqueOrThrow({ where: { id: ctx.organizationId } }))
        .agentRetentionMonths,
    ).toBe(6);
  });

  it("removes decided history past the period, keeps anything open and recent", async () => {
    await purgeOldAgentData(now);
    const db = getDb();
    const left = (
      await db.agentRun.findMany({
        where: { organizationId: ctx.organizationId },
        select: { id: true },
      })
    ).map((r) => r.id);
    expect(left.sort()).toEqual([oldOpen, recent].sort());
    expect(await db.agentProposal.count({ where: { runId: oldDecided } })).toBe(0);
    // An organization that keeps everything is not touched.
    expect(await db.agentRun.count({ where: { id: theirsOld } })).toBe(1);
    const audit = await db.auditEvent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, action: "agent.history_purged" },
    });
    expect(audit.changes).toMatchObject({ runs: 1, proposals: 1 });
  });

  it("goes back to keeping everything", async () => {
    await setAgentRetention(ctx, "");
    expect(
      (await getDb().organization.findUniqueOrThrow({ where: { id: ctx.organizationId } }))
        .agentRetentionMonths,
    ).toBeNull();
  });
});
