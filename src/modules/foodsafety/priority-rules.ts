import { z } from "zod";

/**
 * Risk priority for non-conformances (DECISIONS.md ADR-301). The priority
 * follows the severity people already record, so there is one judgement, not
 * two: CRITICAL is P1, HIGH P2, MEDIUM P3, LOW P4. Each priority has a time to
 * respond (the issue moves past OPEN: someone investigates) and a time to
 * resolve (the issue is closed). The defaults are this product's starting
 * point, not a regulation; each organization sets its own.
 */
export const PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
export type Priority = (typeof PRIORITIES)[number];
export type Severity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

const OF_SEVERITY: Record<Severity, Priority> = {
  CRITICAL: "P1",
  HIGH: "P2",
  MEDIUM: "P3",
  LOW: "P4",
};
export const priorityOf = (severity: Severity): Priority => OF_SEVERITY[severity];

export interface ResponseTarget {
  respondHours: number;
  resolveDays: number;
}
export type ResponseTargets = Record<Priority, ResponseTarget>;

export const DEFAULT_TARGETS: ResponseTargets = {
  P1: { respondHours: 1, resolveDays: 1 },
  P2: { respondHours: 4, resolveDays: 3 },
  P3: { respondHours: 24, resolveDays: 7 },
  P4: { respondHours: 72, resolveDays: 30 },
};

/** The organization's rows over the defaults. */
export function targetsFrom(
  rows: ReadonlyArray<{ priority: string; respondHours: number; resolveDays: number }>,
): ResponseTargets {
  const out = structuredClone(DEFAULT_TARGETS);
  for (const r of rows)
    if ((PRIORITIES as readonly string[]).includes(r.priority))
      out[r.priority as Priority] = { respondHours: r.respondHours, resolveDays: r.resolveDays };
  return out;
}

const target = z
  .object({
    respondHours: z.coerce.number().int().min(1).max(720),
    resolveDays: z.coerce.number().int().min(1).max(365),
  })
  .refine((t) => t.respondHours <= t.resolveDays * 24, {
    error: "respondAfterResolve",
    path: ["respondHours"],
  });

/** Targets as a form sends them; a more urgent priority may not be slower than a less urgent one. */
export const targetsSchema = z
  .object({ P1: target, P2: target, P3: target, P4: target })
  .superRefine((t, ctx) => {
    for (let i = 1; i < PRIORITIES.length; i++) {
      const more = t[PRIORITIES[i - 1]];
      const less = t[PRIORITIES[i]];
      if (more.respondHours > less.respondHours)
        ctx.addIssue({
          code: "custom",
          message: "slowerThanLower",
          path: [PRIORITIES[i - 1], "respondHours"],
        });
      if (more.resolveDays > less.resolveDays)
        ctx.addIssue({
          code: "custom",
          message: "slowerThanLower",
          path: [PRIORITIES[i - 1], "resolveDays"],
        });
    }
  });

const HOUR = 3_600_000;

export interface ResponseState {
  priority: Priority;
  respondBy: Date;
  resolveBy: Date;
  /** Still OPEN after the time to respond. */
  responseLate: boolean;
  /** Not closed after the time to resolve. */
  resolveLate: boolean;
}

/** Where a non-conformance stands against its targets at `now`. */
export function responseState(
  nc: { severity: Severity; status: string; raisedAt: Date; closedAt?: Date | null },
  targets: ResponseTargets,
  now: Date,
): ResponseState {
  const priority = priorityOf(nc.severity);
  const t = targets[priority];
  const respondBy = new Date(nc.raisedAt.getTime() + t.respondHours * HOUR);
  const resolveBy = new Date(nc.raisedAt.getTime() + t.resolveDays * 24 * HOUR);
  const closed = nc.status === "CLOSED";
  return {
    priority,
    respondBy,
    resolveBy,
    responseLate: nc.status === "OPEN" && now > respondBy,
    resolveLate: !closed && now > resolveBy,
  };
}

/**
 * The escalation now due, if any: 1 when still unanswered after the time to
 * respond, 2 when still open after the time to resolve. Only a step past the
 * level already reached is due, so each step is sent once.
 */
export function escalationDue(state: ResponseState, level: number): 1 | 2 | null {
  const due = state.resolveLate ? 2 : state.responseLate ? 1 : 0;
  return due > level ? (due as 1 | 2) : null;
}
