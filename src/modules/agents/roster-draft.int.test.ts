import { beforeAll, describe, expect, it } from "vitest";
import { createEmployee } from "@/modules/hr/service";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { weekStart } from "@/modules/rosters/rules";
import { addShift } from "@/modules/rosters/service";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { createTenant } from "../../../test/support/factories";
import { decideProposal, listProposals, runAgentNow, updateAgent } from "./service";

/** Next week's draft roster from the forecast (ADR-296). */

let ctx: TenantContext;
let branchId: string;
let thisWeek: string;

const drafts = async (status: "OPEN" | "APPROVED" = "OPEN") =>
  (await listProposals(ctx, { status, mine: false })).items.filter(
    (p) => p.kind === "ROSTER_DRAFT",
  );

beforeAll(async () => {
  ({ ctx } = await createTenant("roster-draft"));
  branchId = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  thisWeek = weekStart(businessDate(ctx.timeZone));
  const employee = async (firstName: string) =>
    (
      await createEmployee(ctx, {
        firstName,
        lastName: "Staff",
        jobTitle: "Crew",
        branchId,
        employmentType: "FULL_TIME",
        hireDate: "2025-01-01",
      })
    ).id;
  const sara = await employee("Sara");
  const omar = await employee("Omar");
  // This week's Monday: two shifts; Tuesday: one.
  for (const [employeeId, day, startTime, endTime] of [
    [sara, thisWeek, "08:00", "16:00"],
    [omar, thisWeek, "16:00", "23:00"],
    [sara, addDays(thisWeek, 1), "10:00", "18:00"],
  ] as const)
    await addShift(ctx, { employeeId, branchId, day, startTime, endTime, breakMinutes: "0" });
  await updateAgent(ctx, "LABOUR_SALES", {
    enabled: true,
    autonomy: "SUGGEST",
    runHour: "6",
    settings: { minSalesPerLabourHour: "100", maxSalesPerLabourHour: "300", draftRoster: "on" },
  });
});

describe("draft roster from the forecast (ADR-296)", () => {
  it("proposes next week from this week's pattern, trimmed to what sales need", async () => {
    const r = await runAgentNow(ctx, "LABOUR_SALES");
    expect(r.error).toBeUndefined();
    const [p] = await drafts();
    expect(p.branchId).toBe(branchId);
    const d = p.detail as {
      week: string;
      pattern: string;
      perHour: string;
      days: Array<{
        day: string;
        forecast: string;
        shifts: Array<{ employee: string }>;
        dropped: number;
      }>;
    };
    expect([d.week, d.pattern, d.perHour]).toEqual([addDays(thisWeek, 7), thisWeek, "200.00"]);
    // No sales yet: Monday keeps one shift of two; Tuesday its one.
    expect(d.days[0]).toMatchObject({ day: addDays(thisWeek, 7), forecast: "0.00", dropped: 1 });
    expect(d.days[0]!.shifts.map((s) => s.employee)).toEqual(["Sara Staff"]);
    expect(d.days[1]!.shifts).toHaveLength(1);
  });

  it("adds the shifts as drafts on approval, and is not proposed again once next week has shifts", async () => {
    const [p] = await drafts();
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
    const next = await getDb().rosterShift.findMany({
      where: {
        organizationId: ctx.organizationId,
        branchId,
        day: { gte: new Date(`${addDays(thisWeek, 7)}T00:00:00Z`) },
      },
    });
    expect(next).toHaveLength(2);
    expect(next.every((s) => s.publishedAt === null)).toBe(true);
    expect((await drafts("APPROVED"))[0]!.detail).toMatchObject({ drafted: 2, skipped: 0 });
    await runAgentNow(ctx, "LABOUR_SALES");
    expect(await drafts()).toEqual([]);
  });
});
