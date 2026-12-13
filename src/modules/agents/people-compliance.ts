import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { businessDate } from "@/modules/inventory/rules";
import { canViewTraining, complianceMatrix } from "@/modules/learning/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import {
  docState,
  followUpText,
  urgency,
  type EmployeeIssues,
  type TrainingState,
} from "./people-compliance-rules";
import type { NewProposal } from "./replenishment";
import type { Finding, PeopleComplianceSettings } from "./rules";

/**
 * The people compliance agent (DECISIONS.md ADR-253), for HR: employees
 * (active or on leave) whose documents with an expiry date have expired or
 * expire within the agent's days, and — when the person also sees training —
 * required trainings expired, expiring or overdue. One follow-up per
 * employee for HR to take on (at most 20 a run), in English and Arabic,
 * keyed to the employee so a decided one is not proposed again while it is
 * open. It changes no record.
 */

export function canRunPeopleCompliance(ctx: TenantContext) {
  return hasPermission(ctx.grants, "hr.view");
}

export const MAX_PEOPLE_FOLLOW_UPS = 20;

const day = (d: Date) => d.toISOString().slice(0, 10);

export async function runPeopleCompliance(
  ctx: TenantContext,
  settings: PeopleComplianceSettings,
  count: () => void,
) {
  const today = businessDate(ctx.timeZone);
  const docs = await withTenantTx(ctx.organizationId, (tx) =>
    tx.employeeDocument.findMany({
      where: {
        organizationId: ctx.organizationId,
        expiresOn: { not: null },
        employee: { status: { not: "TERMINATED" } },
      },
      select: {
        type: true,
        expiresOn: true,
        employee: { select: { id: true, number: true } },
      },
    }),
  );
  count();
  const byEmployee = new Map<string, EmployeeIssues>();
  const issuesOf = (id: string, number: string) => {
    let i = byEmployee.get(id);
    if (!i) byEmployee.set(id, (i = { employeeId: id, number, documents: [], trainings: [] }));
    return i;
  };
  const docCounts = { EXPIRED: 0, EXPIRING: 0 };
  for (const d of docs) {
    const exp = day(d.expiresOn!);
    const state = docState(exp, today, settings.withinDays);
    if (!state) continue;
    docCounts[state] += 1;
    issuesOf(d.employee.id, d.employee.number).documents.push({
      type: d.type,
      state,
      expiresOn: exp,
    });
  }

  const trainingCounts = { EXPIRED: 0, EXPIRING: 0, OVERDUE: 0 };
  if (settings.includeTraining && canViewTraining(ctx)) {
    const m = await complianceMatrix(ctx);
    count();
    const courses = new Map(m.courses.map((c) => [c.id, c.code]));
    for (const r of m.rows)
      for (const c of r.cells) {
        if (c.status !== "EXPIRED" && c.status !== "EXPIRING" && c.status !== "OVERDUE") continue;
        trainingCounts[c.status] += 1;
        issuesOf(r.employee.id, r.employee.number).trainings.push({
          course: courses.get(c.courseId) ?? "",
          state: c.status as TrainingState,
          on: c.status === "OVERDUE" ? c.dueOn : c.expiresOn,
        });
      }
  }

  const findings: Finding[] = [];
  const people = [...byEmployee.values()].sort((a, b) => {
    const [ua, da] = urgency(a);
    const [ub, db] = urgency(b);
    return ua - ub || da.localeCompare(db) || a.number.localeCompare(b.number);
  });
  const examples = (pick: (i: EmployeeIssues) => boolean) =>
    people
      .filter(pick)
      .slice(0, 5)
      .map((i) => i.number)
      .join(", ");
  if (docCounts.EXPIRED)
    findings.push({
      severity: "WARNING",
      code: "DOCUMENTS_EXPIRED",
      params: {
        count: docCounts.EXPIRED,
        examples: examples((i) => i.documents.some((d) => d.state === "EXPIRED")),
      },
      link: "hr/employees",
    });
  if (docCounts.EXPIRING)
    findings.push({
      severity: "INFO",
      code: "DOCUMENTS_EXPIRING",
      params: {
        count: docCounts.EXPIRING,
        days: settings.withinDays,
        examples: examples((i) => i.documents.some((d) => d.state === "EXPIRING")),
      },
      link: "hr/employees",
    });
  if (trainingCounts.EXPIRED + trainingCounts.OVERDUE)
    findings.push({
      severity: "WARNING",
      code: "TRAINING_LAPSED",
      params: {
        expired: trainingCounts.EXPIRED,
        overdue: trainingCounts.OVERDUE,
        examples: examples((i) => i.trainings.some((t) => t.state !== "EXPIRING")),
      },
      link: "hr/learning",
    });
  if (trainingCounts.EXPIRING)
    findings.push({
      severity: "INFO",
      code: "TRAINING_EXPIRING",
      params: {
        count: trainingCounts.EXPIRING,
        examples: examples((i) => i.trainings.some((t) => t.state === "EXPIRING")),
      },
      link: "hr/learning",
    });

  const proposals: NewProposal[] = people.slice(0, MAX_PEOPLE_FOLLOW_UPS).map((i) => ({
    kind: "FOLLOW_UP",
    title:
      `${i.number} · ${[...i.documents.map((d) => d.type), ...i.trainings.map((t) => t.course)].join(", ")}`.slice(
        0,
        200,
      ),
    detail: {
      agentKind: "PEOPLE_COMPLIANCE",
      employeeId: i.employeeId,
      nextStep: { kind: "CHECK", ...followUpText(i) },
    },
    // One open follow-up per employee.
    entityType: "employee",
    entityId: i.employeeId,
  }));

  return {
    summary: {
      employees: byEmployee.size,
      documentsExpired: docCounts.EXPIRED,
      documentsExpiring: docCounts.EXPIRING,
      trainingExpired: trainingCounts.EXPIRED,
      trainingExpiring: trainingCounts.EXPIRING,
      trainingOverdue: trainingCounts.OVERDUE,
    },
    findings,
    proposals,
  };
}
