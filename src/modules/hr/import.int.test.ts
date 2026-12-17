import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { EMPLOYEE_TEMPLATE, importEmployees } from "./import";
import { createDepartment, createEmployee } from "./service";

/** Employees by upload (ADR-278). */

let ctx: TenantContext;
let riyadh: string;

const HEAD = [
  "number",
  "first_name",
  "last_name",
  "name_ar",
  "job_title",
  "branch_code",
  "department_code",
  "manager_number",
  "employment_type",
  "hire_date",
  "email",
  "phone",
  "nationality",
  "national_id",
];
const file = (...rows: string[][]) => toCsv(HEAD, rows);
const row = (over: Record<string, string>) =>
  HEAD.map(
    (h) =>
      over[h] ??
      (
        {
          job_title: "Cook",
          branch_code: "RYD",
          employment_type: "FULL_TIME",
          hire_date: "2026-03-01",
          first_name: "A",
          last_name: "B",
        } as Record<string, string>
      )[h] ??
      "",
  );
const employee = (number: string) =>
  getDb().employee.findFirst({
    where: { organizationId: ctx.organizationId, number },
    include: { manager: { select: { number: true } }, department: { select: { code: true } } },
  });

beforeAll(async () => {
  ({ ctx } = await createTenant("employee-import"));
  riyadh = (await createBranch(ctx, { code: "RYD", name: "Riyadh", type: "RESTAURANT" })).id;
  await createBranch(ctx, { code: "JED", name: "Jeddah", type: "RESTAURANT" });
  await createDepartment(ctx, { code: "kit", name: "Kitchen" });
  await createEmployee(ctx, {
    number: "E-1",
    firstName: "Owner",
    lastName: "One",
    jobTitle: "General manager",
    branchId: riyadh,
    employmentType: "FULL_TIME",
    hireDate: "2025-01-01",
  });
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("employee upload (ADR-278)", () => {
  it("imports its own template: a manager and the person reporting to them", async () => {
    const r = await importEmployees(ctx, EMPLOYEE_TEMPLATE);
    expect(r).toMatchObject({ ok: true, imported: 2 });
    const omar = (await employee("E-101"))!;
    expect(omar).toMatchObject({ firstName: "Omar", nameAr: "عمر حسن", nationality: "EG" });
    expect(omar.manager?.number).toBe("E-100");
    expect(omar.employmentType).toBe("FULL_TIME");
  });

  it("takes existing managers, departments, friendly types and gives numbers when empty", async () => {
    const before = await getDb().employee.count({ where: { organizationId: ctx.organizationId } });
    const r = await importEmployees(
      ctx,
      file(
        row({
          number: "E-200",
          department_code: "KIT",
          manager_number: "e-1",
          employment_type: "Part time",
        }),
        row({ first_name: "No", last_name: "Number" }),
      ),
    );
    expect(r).toMatchObject({ ok: true, imported: 2 });
    const e = (await employee("E-200"))!;
    expect(e).toMatchObject({ employmentType: "PART_TIME" });
    expect(e.department?.code).toBe("KIT");
    expect(e.manager?.number).toBe("E-1");
    expect(await getDb().employee.count({ where: { organizationId: ctx.organizationId } })).toBe(
      before + 2,
    );
  });

  it("saves nothing when any row is wrong, and says which", async () => {
    const before = await getDb().employee.count({ where: { organizationId: ctx.organizationId } });
    const r = await importEmployees(
      ctx,
      file(
        row({ number: "E-300" }),
        row({ number: "E-1" }),
        row({ number: "E-301", branch_code: "XXX" }),
        row({ number: "E-302", department_code: "NOPE" }),
        row({ number: "E-303", manager_number: "E-999" }),
        row({ number: "E-304", employment_type: "Seasonal" }),
        row({ number: "E-305", hire_date: "01/03/2026", email: "not-an-email" }),
        row({ number: "E-300" }),
        row({ number: "E-306", manager_number: "E-307" }),
        row({ number: "E-307", manager_number: "E-306" }),
      ),
    );
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.row, e.column, e.message])).toEqual([
      [2, "number", "EMPLOYEE_NUMBER_TAKEN"],
      [3, "branch_code", "unknownBranch"],
      [4, "department_code", "unknownDepartment"],
      [5, "manager_number", "unknownManager"],
      [6, "employment_type", "csvInvalidChoice"],
      [7, "email", "invalidEmail"],
      [7, "hire_date", "invalidDate"],
      [8, "number", "employeeNumberDuplicateInFile"],
      [9, "manager_number", "EMPLOYEE_MANAGER_LOOP"],
      [10, "manager_number", "EMPLOYEE_MANAGER_LOOP"],
    ]);
    expect(await getDb().employee.count({ where: { organizationId: ctx.organizationId } })).toBe(
      before,
    );
  });

  it("needs the HR right at each row's branch", async () => {
    const { ctx: riyadhManager } = await addMember(ctx, "admin", {
      scopeType: "BRANCH",
      branchId: riyadh,
    });
    const r = await importEmployees(
      riyadhManager,
      file(row({ number: "E-400" }), row({ number: "E-401", branch_code: "JED" })),
    );
    expect(r.errors.map((e) => [e.row, e.message])).toEqual([[2, "employeeBranchNotYours"]]);
    const cashier = (await addMember(ctx, "cashier")).ctx;
    await expectAppError(importEmployees(cashier, EMPLOYEE_TEMPLATE), "FORBIDDEN");
  });
});
