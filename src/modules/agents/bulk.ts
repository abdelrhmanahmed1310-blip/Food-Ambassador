import "server-only";
import { z } from "zod";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import {
  AppError,
  businessRuleViolation,
  forbidden,
  notFound,
  validationFailed,
} from "@/server/errors";
import { assignProposal } from "./assign";
import { snoozeProposal } from "./snooze";
import { canSeeAgents, decideProposal, stopScheduledAction } from "./service";

/** At most this many proposals in one go (ADR-219). */
export const MAX_BULK_DECISIONS = 50;

const bulkSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_BULK_DECISIONS),
});

/**
 * Decide several proposals of one kind together (DECISIONS.md ADR-219), with
 * one decision, reason and note. Each is decided on its own, exactly as from
 * the inbox — the same permission check, the same audit and outcome — so one
 * that fails (already decided, not this person's to decide, the work it
 * carries out refused) is reported and the others still go ahead.
 */
export async function decideProposals(ctx: TenantContext, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const r = raw as { ids?: unknown } & Record<string, unknown>;
  const parsed = bulkSchema.safeParse({
    ids: Array.isArray(r?.ids) ? [...new Set(r.ids)] : r?.ids,
  });
  if (!parsed.success) throw validationFailed(parsed.error);
  const { ids } = parsed.data;
  const found = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: ids } },
      select: { id: true, kind: true, title: true },
    }),
  );
  if (found.length !== ids.length) throw notFound("Proposal");
  if (new Set(found.map((p) => p.kind)).size > 1)
    throw businessRuleViolation(
      "PROPOSALS_MIXED_KINDS",
      "Proposals decided together must be of one kind",
    );
  const title = new Map(found.map((p) => [p.id, p.title]));
  const decision = { decision: r.decision, reason: r.reason, note: r.note };
  const decided: string[] = [];
  const createdOrders: string[] = [];
  const failed: Array<{ id: string; title: string; code: string; message: string }> = [];
  for (const id of ids) {
    try {
      const out = await decideProposal(ctx, id, decision);
      decided.push(id);
      createdOrders.push(...out.createdOrders);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      // A wrong decision, reason or note is wrong for all of them: stop at the first.
      if (e.code === "VALIDATION_FAILED" && decided.length === 0 && failed.length === 0) throw e;
      failed.push({ id, title: title.get(id) ?? "", code: e.code, message: e.message });
    }
  }
  return { decided, createdOrders, failed };
}

/**
 * Stop several actions the agents scheduled within their limits (DECISIONS.md
 * ADR-220), of any kind. Each is stopped on its own, exactly as Stop in the
 * inbox — the same permission check and audit — and goes back to the inbox
 * as an open proposal; one that can't be stopped (already carried out or
 * decided, not this person's) is reported and the others are still stopped.
 */
export async function stopScheduledActions(ctx: TenantContext, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const r = raw as { ids?: unknown } | null;
  const parsed = bulkSchema.safeParse({
    ids: Array.isArray(r?.ids) ? [...new Set(r.ids)] : r?.ids,
  });
  if (!parsed.success) throw validationFailed(parsed.error);
  const { ids } = parsed.data;
  const found = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: ids } },
      select: { id: true, title: true },
    }),
  );
  if (found.length !== ids.length) throw notFound("Proposal");
  const title = new Map(found.map((p) => [p.id, p.title]));
  const stopped: string[] = [];
  const failed: Array<{ id: string; title: string; code: string; message: string }> = [];
  for (const id of ids) {
    try {
      await stopScheduledAction(ctx, id);
      stopped.push(id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      failed.push({ id, title: title.get(id) ?? "", code: e.code, message: e.message });
    }
  }
  return { stopped, failed };
}

/**
 * Hand several open proposals to one teammate together, or back to no one
 * (DECISIONS.md ADR-226). Each is handed on by itself, exactly as Hand on in
 * the inbox (ADR-224) — the same checks, notice and audit — so one the
 * teammate couldn't decide, or that is no longer open, is reported and the
 * others still go to them.
 */
export async function assignProposals(ctx: TenantContext, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const r = raw as { ids?: unknown; userId?: unknown } | null;
  const parsed = bulkSchema.safeParse({
    ids: Array.isArray(r?.ids) ? [...new Set(r.ids)] : r?.ids,
  });
  if (!parsed.success) throw validationFailed(parsed.error);
  const { ids } = parsed.data;
  const found = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: ids } },
      select: { id: true, title: true },
    }),
  );
  if (found.length !== ids.length) throw notFound("Proposal");
  const title = new Map(found.map((p) => [p.id, p.title]));
  const handed: string[] = [];
  const failed: Array<{ id: string; title: string; code: string; message: string }> = [];
  for (const id of ids) {
    try {
      await assignProposal(ctx, id, { userId: r?.userId ?? "" });
      handed.push(id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      // A teammate id that isn't one is wrong for all of them: stop at the first.
      if (e.code === "VALIDATION_FAILED" && handed.length === 0 && failed.length === 0) throw e;
      failed.push({ id, title: title.get(id) ?? "", code: e.code, message: e.message });
    }
  }
  return { handed, failed };
}

/**
 * Snooze several open proposals together, for 1, 3 or 7 days or until a day
 * (DECISIONS.md ADR-239). Each is snoozed by itself, exactly as Snooze in the
 * inbox (ADR-221, ADR-231) — the same checks and audit — so one the person
 * couldn't decide, or that is no longer open, is reported and the others are
 * still snoozed. A wrong day count or date refuses the whole batch first.
 */
export async function snoozeProposals(ctx: TenantContext, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const r = raw as { ids?: unknown; days?: unknown; until?: unknown } | null;
  const parsed = bulkSchema.safeParse({
    ids: Array.isArray(r?.ids) ? [...new Set(r.ids)] : r?.ids,
  });
  if (!parsed.success) throw validationFailed(parsed.error);
  const { ids } = parsed.data;
  const found = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: { organizationId: ctx.organizationId, id: { in: ids } },
      select: { id: true, title: true },
    }),
  );
  if (found.length !== ids.length) throw notFound("Proposal");
  const title = new Map(found.map((p) => [p.id, p.title]));
  const how = typeof r?.until === "string" && r.until ? { until: r.until } : { days: r?.days };
  const snoozed: string[] = [];
  const failed: Array<{ id: string; title: string; code: string; message: string }> = [];
  for (const id of ids) {
    try {
      await snoozeProposal(ctx, id, how);
      snoozed.push(id);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      // A wrong day count or date is wrong for all of them: stop at the first.
      const wholeBatch =
        e.code === "VALIDATION_FAILED" || e.details?.rule === "SNOOZE_DATE_OUT_OF_RANGE";
      if (wholeBatch && snoozed.length === 0 && failed.length === 0) throw e;
      failed.push({ id, title: title.get(id) ?? "", code: e.code, message: e.message });
    }
  }
  return { snoozed, failed };
}
