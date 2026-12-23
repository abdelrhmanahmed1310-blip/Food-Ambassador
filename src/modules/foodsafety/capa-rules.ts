import { z } from "zod";
import { optionalText, requiredText } from "@/modules/shared/schemas";

/**
 * CAPA record rules (DECISIONS.md ADR-302): containment, a root-cause method,
 * corrective and preventive actions, an effectiveness check, and for P1
 * (critical) issues a closure approved by a second person. Nothing here closes
 * an issue on its own.
 */

export const RCA_METHODS = [
  "FIVE_WHYS",
  "FISHBONE",
  "PARETO",
  "FMEA",
  "PDCA",
  "DMAIC",
  "OTHER",
] as const;
export type RcaMethod = (typeof RCA_METHODS)[number];

/** The usual fishbone (Ishikawa) headings. */
export const FISHBONE_CATEGORIES = [
  "PEOPLE",
  "EQUIPMENT",
  "METHOD",
  "MATERIAL",
  "MEASUREMENT",
  "ENVIRONMENT",
] as const;

export const ACTION_KINDS = ["CORRECTIVE", "PREVENTIVE"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const EFFECTIVENESS_RESULTS = ["EFFECTIVE", "NOT_EFFECTIVE"] as const;

const whys = z
  .array(optionalText(500))
  .max(5)
  .transform((w) => w.filter((x): x is string => Boolean(x)))
  .refine((w) => w.length > 0, { error: "required" });

const causes = z
  .object(Object.fromEntries(FISHBONE_CATEGORIES.map((c) => [c, optionalText(500)])))
  .refine((c) => Object.values(c).some(Boolean), { error: "required" })
  .transform((c) => Object.fromEntries(Object.entries(c).filter(([, v]) => v)));

/** The analysis, shaped by its method; the root cause it led to is always written out. */
const noted = <M extends "PARETO" | "FMEA" | "PDCA" | "DMAIC" | "OTHER">(m: M) =>
  z.object({ method: z.literal(m), rootCause: requiredText(2000), notes: requiredText(4000) });

export const rcaSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("FIVE_WHYS"), rootCause: requiredText(2000), whys }),
  z.object({ method: z.literal("FISHBONE"), rootCause: requiredText(2000), causes }),
  noted("PARETO"),
  noted("FMEA"),
  noted("PDCA"),
  noted("DMAIC"),
  noted("OTHER"),
]);
export type RcaInput = z.infer<typeof rcaSchema>;

/** What is stored as rca_detail for each method. */
export function rcaDetail(input: RcaInput) {
  if (input.method === "FIVE_WHYS") return { whys: input.whys };
  if (input.method === "FISHBONE") return { causes: input.causes };
  return { notes: input.notes };
}

export const containmentSchema = z.object({ containment: requiredText(2000) });
export const effectivenessSchema = z.object({
  result: z.enum(EFFECTIVENESS_RESULTS, { error: "invalidOption" }),
  note: requiredText(1000),
});

export type ClosureBlocker =
  | "NO_ACTIONS_VERIFIED"
  | "ACTIONS_NOT_VERIFIED"
  | "NO_CONTAINMENT"
  | "NO_ROOT_CAUSE"
  | "NO_PREVENTIVE_ACTION"
  | "EFFECTIVENESS_NOT_CONFIRMED";

interface CapaState {
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  containment: string | null;
  rootCause: string | null;
  effectivenessResult: string | null;
  actions: ReadonlyArray<{ status: string; kind: string }>;
}

/** P1 (critical) issues need the full record and a second person to approve closing. */
export const needsClosureApproval = (severity: CapaState["severity"]) => severity === "CRITICAL";

/**
 * What still stands in the way of closing. Every issue needs its actions
 * verified (ADR-035); a P1 also needs containment, a root cause, a verified
 * preventive action and a confirmed effective check.
 */
export function closureBlockers(nc: CapaState): ClosureBlocker[] {
  const out: ClosureBlocker[] = [];
  if (nc.actions.some((a) => a.status !== "VERIFIED")) out.push("ACTIONS_NOT_VERIFIED");
  if (!needsClosureApproval(nc.severity)) return out;
  if (nc.actions.length === 0) out.push("NO_ACTIONS_VERIFIED");
  if (!nc.containment) out.push("NO_CONTAINMENT");
  if (!nc.rootCause) out.push("NO_ROOT_CAUSE");
  if (!nc.actions.some((a) => a.kind === "PREVENTIVE" && a.status === "VERIFIED"))
    out.push("NO_PREVENTIVE_ACTION");
  if (nc.effectivenessResult !== "EFFECTIVE") out.push("EFFECTIVENESS_NOT_CONFIRMED");
  return out;
}

/** The effectiveness check comes once every action is verified, and there is at least one. */
export const canCheckEffectiveness = (actions: CapaState["actions"]) =>
  actions.length > 0 && actions.every((a) => a.status === "VERIFIED");
