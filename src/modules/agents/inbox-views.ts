import "server-only";
import { z } from "zod";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, forbidden, notFound, validationFailed } from "@/server/errors";
import { AGENT_KINDS, PROPOSAL_KINDS } from "./rules";
import { canSeeAgents } from "./service";

/** At most this many saved views per person (ADR-227). */
export const MAX_INBOX_VIEWS = 20;

const viewSchema = z.object({
  name: z.string().trim().min(1).max(40),
  agent: z
    .union([z.literal(""), z.enum(AGENT_KINDS)])
    .optional()
    .transform((v) => v || undefined),
  kind: z
    .union([z.literal(""), z.enum(PROPOSAL_KINDS)])
    .optional()
    .transform((v) => v || undefined),
  branch: z
    .union([z.literal(""), z.uuid()])
    .optional()
    .transform((v) => v || undefined),
  mine: z
    .union([z.boolean(), z.literal("1"), z.literal("")])
    .optional()
    .transform((v) => v === true || v === "1" || undefined),
});

export type InboxViewFilters = {
  agent?: string;
  kind?: string;
  branch?: string;
  mine?: true;
};

/**
 * This person's saved inbox views (DECISIONS.md ADR-227), by name. A view only
 * keeps filters; what it shows is worked out when opened, within the person's
 * access then (a branch they no longer work in is ignored, ADR-222).
 */
export async function listInboxViews(ctx: TenantContext) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentInboxView.findMany({
      where: { organizationId: ctx.organizationId, userId: ctx.userId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, filters: true },
    }),
  );
  return rows.map((r) => ({ id: r.id, name: r.name, filters: r.filters as InboxViewFilters }));
}

/** Save the filters under a name; the same name replaces the view. At least one filter. */
export async function saveInboxView(ctx: TenantContext, raw: unknown) {
  if (!canSeeAgents(ctx)) throw forbidden();
  const parsed = viewSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const { name, ...rest } = parsed.data;
  const filters = Object.fromEntries(
    Object.entries(rest).filter(([, v]) => v !== undefined),
  ) as InboxViewFilters;
  if (Object.keys(filters).length === 0)
    throw businessRuleViolation("VIEW_WITHOUT_FILTERS", "Choose at least one filter to save");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const where = { organizationId: ctx.organizationId, userId: ctx.userId };
    const existing = await tx.agentInboxView.findFirst({ where: { ...where, name } });
    if (existing)
      return tx.agentInboxView.update({
        where: { id: existing.id },
        data: { filters },
        select: { id: true, name: true, filters: true },
      });
    if ((await tx.agentInboxView.count({ where })) >= MAX_INBOX_VIEWS)
      throw businessRuleViolation(
        "TOO_MANY_VIEWS",
        `At most ${MAX_INBOX_VIEWS} saved views; remove one first`,
      );
    return tx.agentInboxView.create({
      data: { ...where, name, filters },
      select: { id: true, name: true, filters: true },
    });
  });
}

/** Remove one of this person's views. */
export async function deleteInboxView(ctx: TenantContext, viewId: string) {
  if (!canSeeAgents(ctx)) throw forbidden();
  if (!z.uuid().safeParse(viewId).success) throw notFound("View");
  const r = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentInboxView.deleteMany({
      where: { organizationId: ctx.organizationId, userId: ctx.userId, id: viewId },
    }),
  );
  if (r.count === 0) throw notFound("View");
}

/** The inbox link for a view's filters. */
export function inboxViewQuery(f: InboxViewFilters) {
  const q = new URLSearchParams({ status: "OPEN" });
  if (f.agent) q.set("agent", f.agent);
  if (f.kind) q.set("kind", f.kind);
  if (f.branch) q.set("branch", f.branch);
  if (f.mine) q.set("mine", "1");
  return q.toString();
}
