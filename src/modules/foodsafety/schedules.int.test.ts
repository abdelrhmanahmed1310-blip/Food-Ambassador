import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  alertOverdueChecklists,
  checklistsOnTime,
  createSchedule,
  listSchedules,
  removeSchedule,
  todaysChecklists,
} from "./schedules";
import { addChecklistItem, completeChecklist, createTemplate } from "./service";

/** Checklists by shift (ADR-303). Branches in Riyadh time (UTC+3, no daylight saving). */

let ctx: TenantContext;
let cairo: string;
let giza: string;
let opening: string;
let scheduleId: string;
let quality: { user: { id: string }; ctx: TenantContext };
let gizaLead: { user: { id: string }; ctx: TenantContext };
const TZ = "Asia/Riyadh";
const D = businessDate(TZ);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+03:00`);

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}

beforeAll(async () => {
  ({ ctx } = await createTenant("shift-checklists"));
  cairo = (
    await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT", timeZone: TZ })
  ).id;
  giza = (await createBranch(ctx, { code: "GIZ", name: "Giza", type: "RESTAURANT", timeZone: TZ }))
    .id;
  opening = (await createTemplate(ctx, { name: "Opening checks" })).id;
  await addChecklistItem(ctx, opening, { text: "Hand-wash station stocked", kind: "YES_NO" });
  quality = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
  gizaLead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: giza });
});

describe("checklists by shift (ADR-303)", () => {
  it("schedules a checklist at a branch, once, for a real role, by its managers", async () => {
    const input = {
      templateId: opening,
      branchId: cairo,
      shift: "OPENING",
      dueTime: "09:00",
      days: ["1", "2", "3", "4", "5", "6", "7"],
      roleKey: "food_safety",
    };
    scheduleId = (await createSchedule(ctx, input)).id;
    await expectRule(createSchedule(ctx, input), "SCHEDULE_EXISTS");
    await expectRule(
      createSchedule(ctx, { ...input, branchId: giza, roleKey: "night_owl" }),
      "ROLE_NOT_FOUND",
    );
    await expect(createSchedule(gizaLead.ctx, { ...input, branchId: cairo })).rejects.toThrow();
    // Counted from before today, so earlier days can be checked below.
    await getDb().checklistSchedule.update({
      where: { id: scheduleId },
      data: { createdAt: at(addDays(D, -10), "00:00") },
    });
    const listed = await listSchedules(gizaLead.ctx);
    expect(listed).toHaveLength(0);
    expect((await listSchedules(ctx))[0]).toMatchObject({ dueTime: "09:00", canRemove: true });
  });

  it("is due, then overdue, told once to whose job it is and the managers", async () => {
    let today = await todaysChecklists(quality.ctx, at(D, "08:00"));
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ status: "DUE", mine: true, canRun: true, date: D });
    // The owner manages but is not the food safety role.
    expect((await todaysChecklists(ctx, at(D, "08:00")))[0].mine).toBe(false);
    today = await todaysChecklists(quality.ctx, at(D, "10:00"));
    expect(today[0].status).toBe("OVERDUE");

    await alertOverdueChecklists(at(D, "10:00"));
    await alertOverdueChecklists(at(D, "10:15"));
    const told = await getDb().notification.findMany({
      where: { organizationId: ctx.organizationId, kind: "CHECKLIST_OVERDUE" },
      select: { userId: true },
    });
    const users = told.map((n) => n.userId).sort();
    console.log("TOLD", users, ctx.userId, quality.user.id, gizaLead.user.id);
    expect(users).toEqual([ctx.userId, quality.user.id].sort());
    expect(users).not.toContain(gizaLead.user.id);
  });

  it("done late today; earlier days missed; share on time over the last days", async () => {
    const item = await getDb().checklistItem.findFirstOrThrow({ where: { templateId: opening } });
    const run = await completeChecklist(quality.ctx, opening, {
      branchId: cairo,
      answers: [{ itemId: item.id, yes: "yes" }],
    });
    await getDb().checklistRun.update({
      where: { id: (run as { id: string }).id },
      data: { completedAt: at(D, "09:30") },
    });
    const today = await todaysChecklists(quality.ctx, at(D, "10:00"));
    expect(today[0]).toMatchObject({ status: "DONE_LATE", doneAt: "09:30" });
    // Three days later: D late, D+1 and D+2 missed; today (D+3) not counted.
    expect(await checklistsOnTime(ctx, 3, at(addDays(D, 3), "12:00"))).toEqual({
      due: 3,
      onTime: 0,
      late: 1,
      missed: 2,
    });
  });

  it("a removed schedule is no longer due", async () => {
    await removeSchedule(ctx, scheduleId);
    expect(await todaysChecklists(ctx, at(D, "08:00"))).toHaveLength(0);
  });
});
