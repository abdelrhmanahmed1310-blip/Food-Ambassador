import { z } from "zod";
import { isCalendarDate } from "@/lib/dates";
import {
  optionalText,
  optionalUuidSchema,
  requiredText,
  uuidSchema,
} from "@/modules/shared/schemas";

/**
 * Supplier corrective action requests, SCARs (DECISIONS.md ADR-308):
 * OPEN → RESPONDED (the supplier's answer, recorded by staff) → CLOSED once
 * someone other than the person who recorded the answer has verified it. A
 * response can be sent back (to OPEN, with a new due date); a request can be
 * cancelled with a reason. Nothing blocks or approves a supplier by itself.
 */
export const SCAR_SOURCES = [
  "RECEIVING",
  "NON_CONFORMANCE",
  "COMPLAINT",
  "AUDIT",
  "OTHER",
] as const;
export const SCAR_STATUSES = ["OPEN", "RESPONDED", "CLOSED", "CANCELLED"] as const;
export type ScarStatus = (typeof SCAR_STATUSES)[number];

const date = z.string().trim().refine(isCalendarDate, { error: "invalidDate" });

export const raiseSchema = z.object({
  supplierId: uuidSchema,
  source: z.enum(SCAR_SOURCES, { error: "invalidOption" }),
  title: requiredText(200),
  description: requiredText(2000),
  responseDueOn: date,
  nonConformanceId: optionalUuidSchema,
  auditId: optionalUuidSchema,
});

export const responseSchema = z.object({
  rootCause: requiredText(2000),
  correctiveAction: requiredText(2000),
  preventiveAction: optionalText(2000),
});

export const sendBackSchema = z.object({ reason: requiredText(1000), responseDueOn: date });
export const noteSchema = z.object({ note: requiredText(1000) });

/** Overdue: still waiting for the supplier's answer after its due date (YYYY-MM-DD, local). */
export const scarOverdue = (status: string, dueOn: string, today: string) =>
  status === "OPEN" && dueOn < today;

export const isOpen = (status: string) => status === "OPEN" || status === "RESPONDED";
