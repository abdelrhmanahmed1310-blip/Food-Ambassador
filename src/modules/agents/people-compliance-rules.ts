/**
 * The people compliance agent's pure rules (DECISIONS.md ADR-253): which
 * employee documents and required trainings need HR, and the follow-up
 * each employee gets, in English and Arabic (no names in the text: the
 * proposal title carries the employee number).
 */

export type DocState = "EXPIRED" | "EXPIRING" | null;

/** A document's state on `today` (YYYY-MM-DD): expired before today, expiring within `days`. */
export function docState(expiresOn: string | null, today: string, days: number): DocState {
  if (!expiresOn) return null;
  if (expiresOn < today) return "EXPIRED";
  const until = new Date(`${today}T00:00:00Z`);
  until.setUTCDate(until.getUTCDate() + days);
  return expiresOn <= until.toISOString().slice(0, 10) ? "EXPIRING" : null;
}

export type TrainingState = "EXPIRED" | "EXPIRING" | "OVERDUE";

export interface EmployeeIssues {
  employeeId: string;
  number: string;
  documents: Array<{ type: string; state: "EXPIRED" | "EXPIRING"; expiresOn: string }>;
  trainings: Array<{ course: string; state: TrainingState; on: string | null }>;
}

const DOC_EN: Record<string, string> = {
  NATIONAL_ID: "national ID",
  IQAMA: "iqama",
  PASSPORT: "passport",
  WORK_PERMIT: "work permit",
  HEALTH_CERTIFICATE: "health certificate",
  DRIVING_LICENSE: "driving licence",
  CONTRACT: "contract",
  OTHER: "document",
};
const DOC_AR: Record<string, string> = {
  NATIONAL_ID: "الهوية الوطنية",
  IQAMA: "الإقامة",
  PASSPORT: "جواز السفر",
  WORK_PERMIT: "تصريح العمل",
  HEALTH_CERTIFICATE: "الشهادة الصحية",
  DRIVING_LICENSE: "رخصة القيادة",
  CONTRACT: "العقد",
  OTHER: "المستند",
};

/** How urgent: anything expired or overdue first, then the earliest date. */
export function urgency(i: EmployeeIssues): [number, string] {
  const bad =
    i.documents.some((d) => d.state === "EXPIRED") ||
    i.trainings.some((t) => t.state !== "EXPIRING");
  const dates = [
    ...i.documents.map((d) => d.expiresOn),
    ...i.trainings.flatMap((t) => (t.on ? [t.on] : [])),
  ].sort();
  return [bad ? 0 : 1, dates[0] ?? "9999-12-31"];
}

/** The follow-up's next step for one employee, in both languages. */
export function followUpText(i: EmployeeIssues) {
  const en: string[] = [];
  const ar: string[] = [];
  for (const d of i.documents) {
    en.push(
      d.state === "EXPIRED"
        ? `Renew the ${DOC_EN[d.type] ?? "document"} (expired ${d.expiresOn}).`
        : `Renew the ${DOC_EN[d.type] ?? "document"} before ${d.expiresOn}.`,
    );
    ar.push(
      d.state === "EXPIRED"
        ? `جدّد ${DOC_AR[d.type] ?? "المستند"} (انتهى في ${d.expiresOn}).`
        : `جدّد ${DOC_AR[d.type] ?? "المستند"} قبل ${d.expiresOn}.`,
    );
  }
  for (const t of i.trainings) {
    const on = t.on ?? "";
    en.push(
      t.state === "OVERDUE"
        ? `Book the required training ${t.course} (due ${on}).`
        : t.state === "EXPIRED"
          ? `Refresh the training ${t.course} (expired ${on}).`
          : `Refresh the training ${t.course} before ${on}.`,
    );
    ar.push(
      t.state === "OVERDUE"
        ? `احجز التدريب المطلوب ${t.course} (كان مستحقًا في ${on}).`
        : t.state === "EXPIRED"
          ? `جدّد التدريب ${t.course} (انتهى في ${on}).`
          : `جدّد التدريب ${t.course} قبل ${on}.`,
    );
  }
  return {
    title: { en: `Keep ${i.number}'s papers current`, ar: `تحديث مستندات ${i.number}` },
    body: { en: en.join(" "), ar: ar.join(" ") },
  };
}
