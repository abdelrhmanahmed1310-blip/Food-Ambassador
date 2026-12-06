import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { assignProposal } from "./assign";
import { INBOX_HEADERS, inboxCsv } from "./inbox-export";
import { updateAgent } from "./service";
import { snoozeProposal } from "./snooze";

/** The inbox as a file, with the page's status and filters (ADR-240). */

let ctx: TenantContext;
let jed: TenantContext;
const now = new Date();
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

beforeAll(async () => {
  ({ ctx } = await createTenant("agents-inbox-export", { timeZone: "UTC" }));
  const branchId = (await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" }))
    .id;
  jed = (await addMember(ctx, "branch_manager", { scopeType: "BRANCH", branchId }, "export-jed"))
    .ctx;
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
      finishedAt: hoursAgo(20),
    },
  });
  const make = async (title: string, h: number) =>
    (
      await db.agentProposal.create({
        data: {
          organizationId: ctx.organizationId,
          agentId: agent.id,
          runId: run.id,
          kind: "RAISE_NC",
          title,
          branchId,
          createdAt: hoursAgo(h),
        },
      })
    ).id;
  const handed = await make("Handed on", 10);
  await make("Waiting", 5);
  const snoozed = await make("Snoozed", 3);
  await assignProposal(ctx, handed, { userId: jed.userId });
  await snoozeProposal(ctx, snoozed, { days: 3 });
});

afterAll(async () => {
  await getDb().$disconnect();
});

const rows = async (raw: Parameters<typeof inboxCsv>[1]) =>
  (await inboxCsv(ctx, raw, now)).replace(/^﻿/, "").trim().split(/\r?\n/);

describe("the inbox as a file (ADR-240)", () => {
  it("lists what the page lists, newest first, with waiting hours and who has it", async () => {
    const [header, ...lines] = await rows({ status: "OPEN" });
    expect(header).toBe(INBOX_HEADERS.join(","));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^[^,]+,FOOD_SAFETY,RAISE_NC,Waiting,OPEN,JED,5,,,,,,$/);
    expect(lines[1]).toMatch(/,Handed on,OPEN,JED,10,Test export-jed,/);
  });

  it("keeps the snoozed list and filters", async () => {
    const [, ...snoozed] = await rows({ status: "OPEN", snoozed: true });
    expect(snoozed).toHaveLength(1);
    expect(snoozed[0]).toContain(",Snoozed,OPEN,JED,3,,");
    const [, ...none] = await rows({ status: "OPEN", kind: "REORDER" });
    expect(none).toEqual([]);
  });
});
