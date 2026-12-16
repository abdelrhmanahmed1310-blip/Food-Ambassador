import "server-only";
import { toCsv } from "@/lib/csv";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import {
  fileTooLarge,
  missingColumns,
  parseImport,
  rowErrors,
  type ImportResult,
  type RowError,
} from "@/modules/inventory/csv";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { forbidden } from "@/server/errors";
import {
  EMPLOYMENT_TYPES,
  createEmployeeInTx,
  employeeSchema,
  employeeUniqueError,
} from "./service";

/**
 * Employees by upload (DECISIONS.md ADR-278): the team taken on in one file
 * when an organization starts with HR. New employees only — an employee
 * number already used is an error, so an import never changes a person's
 * record. Managers may be existing employees or others in the same file.
 * Each row needs hr.manage at its branch. Each employee is created through
 * the same service as one added by hand, all in one transaction: nothing is
 * saved unless every row is valid. Salaries, bank accounts and app accounts
 * are not imported — they stay with their own pages and rights (ADR-131).
 */

export const MAX_EMPLOYEE_ROWS = 2000;

export const EMPLOYEE_TEMPLATE = toCsv(
  [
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
  ],
  [
    [
      "E-100",
      "Sara",
      "Ali",
      "سارة علي",
      "Branch manager",
      "RYD",
      "",
      "",
      "FULL_TIME",
      "2026-01-05",
      "sara@example.com",
      "+966500000001",
      "SA",
      "",
    ],
    [
      "E-101",
      "Omar",
      "Hassan",
      "عمر حسن",
      "Chef",
      "RYD",
      "",
      "E-100",
      "FULL_TIME",
      "2026-02-01",
      "",
      "+966500000002",
      "EG",
      "",
    ],
  ],
);

const COLUMNS: Record<string, string> = {
  number: "number",
  firstName: "first_name",
  lastName: "last_name",
  nameAr: "name_ar",
  jobTitle: "job_title",
  branchId: "branch_code",
  departmentId: "department_code",
  managerId: "manager_number",
  employmentType: "employment_type",
  hireDate: "hire_date",
  email: "email",
  phone: "phone",
  nationality: "nationality",
  nationalId: "national_id",
  userId: "",
};
const columnFor = (path: string) => COLUMNS[path] ?? path;

const TYPE_WORDS: Record<string, string> = {
  "full time": "FULL_TIME",
  "full-time": "FULL_TIME",
  fulltime: "FULL_TIME",
  "دوام كامل": "FULL_TIME",
  "part time": "PART_TIME",
  "part-time": "PART_TIME",
  "دوام جزئي": "PART_TIME",
  contract: "CONTRACT",
  contractor: "CONTRACT",
  عقد: "CONTRACT",
  temporary: "TEMPORARY",
  temp: "TEMPORARY",
  مؤقت: "TEMPORARY",
};
const typeFrom = (v: string) =>
  TYPE_WORDS[v.trim().toLowerCase()] ??
  v
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

/** Any value that is a valid uuid, to validate a row whose manager is in the file. */
const IN_FILE = "00000000-0000-4000-8000-000000000002";

class Rejected extends Error {
  constructor(readonly errors: RowError[]) {
    super("employee import rejected");
  }
}

export async function importEmployees(ctx: TenantContext, text: string): Promise<ImportResult> {
  if (!holdsAnyGrant(ctx.grants, "hr.manage")) throw forbidden();
  const parsed = parseImport(text);
  if (!parsed)
    return { ok: false, imported: 0, errors: [{ row: 0, column: "", message: "csvMalformed" }] };
  const { headers, records } = parsed;
  if (records.length === 0 || records.length > MAX_EMPLOYEE_ROWS)
    return fileTooLarge(records.length);
  const missing = missingColumns(headers, [
    "first_name",
    "last_name",
    "job_title",
    "branch_code",
    "employment_type",
    "hire_date",
  ]);
  if (missing) return missing;

  try {
    return await withTenantTx(ctx.organizationId, async (tx) => {
      const org = ctx.organizationId;
      const [branches, departments, employees] = await Promise.all([
        tx.branch.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true },
        }),
        tx.department.findMany({
          where: { organizationId: org, archivedAt: null },
          select: { id: true, code: true },
        }),
        tx.employee.findMany({
          where: { organizationId: org },
          select: { id: true, number: true, status: true },
        }),
      ]);
      const branchByCode = new Map(branches.map((b) => [b.code.toUpperCase(), b.id]));
      const departmentByCode = new Map(departments.map((d) => [d.code.toUpperCase(), d.id]));
      const employeeByNumber = new Map(employees.map((e) => [e.number.toUpperCase(), e]));
      const cell = (r: Record<string, string>, name: string) => (r[name] ?? "").trim();
      const inFile = new Map<string, number>(); // number → row
      for (const [i, r] of records.entries()) {
        const n = cell(r, "number").toUpperCase();
        if (n && !inFile.has(n)) inFile.set(n, i + 1);
      }

      const errors: RowError[] = [];
      const rows: Array<{
        row: number;
        input: Record<string, string>;
        number: string | null;
        managerInFile: string | null;
      }> = [];
      const seen = new Set<string>();
      for (const [i, r] of records.entries()) {
        const row = i + 1;
        const number = cell(r, "number").toUpperCase() || null;
        const branchCell = cell(r, "branch_code").toUpperCase();
        const branchId = branchByCode.get(branchCell);
        const departmentCell = cell(r, "department_code").toUpperCase();
        const departmentId = departmentCell ? departmentByCode.get(departmentCell) : undefined;
        const managerCell = cell(r, "manager_number").toUpperCase();
        const existingManager = managerCell ? employeeByNumber.get(managerCell) : undefined;
        const managerInFile = managerCell && !existingManager && inFile.has(managerCell);
        let bad = false;
        const push = (column: string, message: string, value?: string) => {
          errors.push({ row, column, message, ...(value !== undefined ? { value } : {}) });
          bad = true;
        };
        if (number && employeeByNumber.has(number)) push("number", "EMPLOYEE_NUMBER_TAKEN");
        else if (number && seen.has(number)) push("number", "employeeNumberDuplicateInFile");
        if (number) seen.add(number);
        if (!branchId) push("branch_code", branchCell ? "unknownBranch" : "required");
        else if (!hasPermission(ctx.grants, "hr.manage", { branchId }))
          push("branch_code", "employeeBranchNotYours");
        if (departmentCell && !departmentId) push("department_code", "unknownDepartment");
        if (managerCell && !existingManager && !managerInFile)
          push("manager_number", "unknownManager");
        if (existingManager?.status === "TERMINATED")
          push("manager_number", "EMPLOYEE_MANAGER_INVALID");
        if (managerCell && managerCell === number) push("manager_number", "EMPLOYEE_MANAGER_LOOP");
        const typeCell = cell(r, "employment_type");
        const input = {
          number: number ?? "",
          firstName: r.first_name ?? "",
          lastName: r.last_name ?? "",
          nameAr: r.name_ar ?? "",
          email: cell(r, "email"),
          phone: cell(r, "phone"),
          nationality: cell(r, "nationality"),
          nationalId: cell(r, "national_id"),
          jobTitle: r.job_title ?? "",
          branchId: branchId ?? "",
          departmentId: departmentId ?? "",
          managerId: existingManager?.id ?? (managerInFile ? IN_FILE : ""),
          employmentType: typeFrom(typeCell),
          hireDate: cell(r, "hire_date"),
        };
        const check = employeeSchema.safeParse(input);
        if (!check.success)
          for (const issue of check.error.issues) {
            const path = String(issue.path[0]);
            if (path === "branchId" && !branchId) continue;
            if (path === "employmentType")
              push(
                "employment_type",
                typeCell ? "csvInvalidChoice" : "csvChoiceRequired",
                typeCell,
              );
            else push(columnFor(path), issue.message);
          }
        // The allowed values for an employment type error.
        const last = errors.at(-1);
        if (last?.row === row && last.column === "employment_type") last.allowed = EMPLOYMENT_TYPES;
        if (!bad)
          rows.push({
            row,
            input,
            number,
            managerInFile: managerInFile ? managerCell : null,
          });
      }

      // Managers within the file must not report to each other in a circle.
      const managerOf = new Map(
        rows.filter((r) => r.number).map((r) => [r.number!, r.managerInFile]),
      );
      for (const r of rows) {
        const visited = new Set<string>();
        let at: string | null = r.managerInFile;
        while (at && !visited.has(at)) {
          if (at === r.number) {
            errors.push({ row: r.row, column: "manager_number", message: "EMPLOYEE_MANAGER_LOOP" });
            break;
          }
          visited.add(at);
          at = managerOf.get(at) ?? null;
        }
      }
      errors.sort((a, b) => a.row - b.row);
      if (errors.length > 0) throw new Rejected(errors);

      // Write: everyone first (managers in the file after), through the ordinary service.
      const created = new Map<string, string>(); // number → id
      const made: Array<{ id: string; managerInFile: string | null; row: number }> = [];
      for (const r of rows) {
        try {
          const e = await createEmployeeInTx(tx, ctx, {
            ...r.input,
            managerId: r.managerInFile ? "" : r.input.managerId,
          });
          created.set(e.number.toUpperCase(), e.id);
          made.push({ id: e.id, managerInFile: r.managerInFile, row: r.row });
        } catch (error) {
          throw new Rejected(rowErrors(r.row, employeeUniqueError(error), columnFor));
        }
      }
      for (const m of made)
        if (m.managerInFile)
          await tx.employee.update({
            where: { id: m.id },
            data: { managerId: created.get(m.managerInFile)! },
          });
      await recordAudit(tx, actorOf(ctx), {
        action: "employee.imported",
        entityType: "employee",
        changes: { count: made.length },
      });
      return { ok: true, imported: made.length, errors: [] };
    });
  } catch (error) {
    if (error instanceof Rejected) return { ok: false, imported: 0, errors: error.errors };
    throw error;
  }
}
