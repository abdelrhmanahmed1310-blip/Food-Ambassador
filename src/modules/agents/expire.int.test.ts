import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { agentActivity } from "./activity";
import { expireStaleProposals } from "./expire";
import { listProposals, updateAgent } from "./service";

/** Open proposals left past the agent's days are closed undecided (ADR-218). */

let ctx: TenantContext;
let agentId: string;
const now = new Date();
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

const setDays = (expireAfterDays: number) =>
  updateAgent(ctx, "FOOD_SAFETY", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { expireAfterDays },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-expire", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  await setDays(0);
  const db = getDb();
  agentId = (
    await db.agent.findFirstOrThrow({
      where: { organizationId: ctx.organizationId, kind: "FOOD_SAFETY" },
    })
  ).id;
  const run = await db.agentRun.create({
    data: {
      organizationId: ctx.organizationId,
      agentId,
      trigger: "SCHEDULE",
      status: "SUCCEEDED",
      finishedAt: daysAgo(20),
    },
  });
  const proposal = (title: string, createdAt: Date, extra: object = {}) =>
    db.agentProposal.create({
      data: {
        organizationId: ctx.organizationId,
        agentId,
        runId: run.id,
        kind: "RAISE_NC",
        title,
        branchId,
        createdAt,
        ...extra,
      },
    });
  await proposal("Recent", daysAgo(3));
  await proposal("Old", daysAgo(15));
  await proposal("Old but scheduled", daysAgo(15), {
    status: "SCHEDULED",
    scheduledFor: daysAgo(14),
  });
  await proposal("Old and rejected", daysAgo(15), { status: "REJECTED", decidedAt: daysAgo(14) });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const byTitle = async () =>
  Object.fromEntries(
    (
      await getDb().agentProposal.findMany({
        where: { organizationId: ctx.organizationId, agentId },
        select: { title: true, status: true, expiredAt: true, decidedAt: true },
      })
    ).map((p) => [p.title, p]),
  );

describe("closing stale proposals (ADR-218)", () => {
  it("closes nothing while the days are 0", async () => {
    await expireStaleProposals(now);
    expect((await byTitle()).Old.status).toBe("OPEN");
  });

  it("closes open proposals past the days, undecided, and shows them", async () => {
    await setDays(14);
    await expireStaleProposals(now);
    const p = await byTitle();
    expect(p.Old).toMatchObject({ status: "EXPIRED", expiredAt: now, decidedAt: null });
    expect(p.Recent.status).toBe("OPEN");
    expect(p["Old but scheduled"].status).toBe("SCHEDULED");
    expect(p["Old and rejected"].status).toBe("REJECTED");

    const expired = await listProposals(ctx, { status: "EXPIRED" });
    expect(expired.items.map((i) => i.title)).toEqual(["Old"]);
    const activity = await agentActivity(ctx, {});
    expect(
      activity.events.filter((e) => e.type === "EXPIRED").map((e) => [e.title, e.actorUserId]),
    ).toEqual([["Old", null]]);
  });
});
