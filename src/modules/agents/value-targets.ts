import "server-only";
import { z } from "zod";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { validationFailed } from "@/server/errors";
import { reachBranchIdsInTx } from "./reach";
import { canSeeKind } from "./service";
import { agentValue } from "./value-report";
import { businessDate } from "@/modules/inventory/rules";
import {
  branchTargets,
  TARGET_AGENTS,
  TARGET_METRIC,
  targetProgress,
  type TargetAgent,
} from "./value-rules";

/**
 * Monthly targets for what the agents recover or save (DECISIONS.md
 * ADR-261), for the agents whose proposals carry money. A target is in the
 * organization's base currency when it is set, and covers the whole
 * organization.
 */
export async function valueTargets(ctx: TenantContext) {
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentValueTarget.findMany({
      where: { organizationId: ctx.organizationId },
      select: { agentKind: true, monthlyAmount: true, currency: true },
    }),
  );
  const byAgent = new Map(rows.map((r) => [r.agentKind as string, r]));
  return TARGET_AGENTS.filter((agent) => canSeeKind(ctx, agent)).map((agent) => {
    const r = byAgent.get(agent);
    return {
      agent,
      metric: TARGET_METRIC[agent],
      monthlyAmount: r ? new Decimal(r.monthlyAmount.toString()).toFixed(2) : null,
      currency: r?.currency ?? null,
    };
  });
}

const amountSchema = z.union([
  z.literal("").transform(() => null),
  z
    .string()
    .trim()
    .regex(/^\d{1,12}(\.\d{1,2})?$/, { error: "invalidDecimal" })
    .refine((v) => new Decimal(v).gt(0), { error: "invalidDecimal" }),
]);

const targetsSchema = z
  .object(Object.fromEntries(TARGET_AGENTS.map((a) => [a, amountSchema.optional()])))
  .strict();

/**
 * Set or clear (empty) the monthly targets given, per agent, in the base
 * currency. Agents left out keep theirs. Settings managers only.
 */
export async function setValueTargets(ctx: TenantContext, raw: unknown) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = targetsSchema.safeParse(raw);
  if (!parsed.success) throw validationFailed(parsed.error);
  const given = Object.entries(parsed.data).filter(([, v]) => v !== undefined) as Array<
    [TargetAgent, string | null]
  >;
  await withTenantTx(ctx.organizationId, async (tx) => {
    for (const [agentKind, amount] of given) {
      const key = { organizationId: ctx.organizationId, agentKind };
      if (amount === null) await tx.agentValueTarget.deleteMany({ where: key });
      else
        await tx.agentValueTarget.upsert({
          where: { organizationId_agentKind: key },
          create: { ...key, monthlyAmount: amount, currency: ctx.baseCurrency },
          update: { monthlyAmount: amount, currency: ctx.baseCurrency },
        });
    }
    if (given.length)
      await recordAudit(tx, actorOf(ctx), {
        action: "agent.value_targets_set",
        entityType: "organization",
        entityId: ctx.organizationId,
        changes: { targets: Object.fromEntries(given), currency: ctx.baseCurrency },
      });
  });
}

/**
 * This month so far against each target (ADR-261), and each branch's share
 * of it by its share of the month's POS sales (ADR-263). The whole
 * organization's figures go to those who see it; a person who works in some
 * branches gets only those branches' shares. Only branches whose company
 * currency is the target's take part in the split.
 */
export async function valueTargetProgress(ctx: TenantContext) {
  const targets = (await valueTargets(ctx)).filter((t) => t.monthlyAmount && t.currency);
  if (!targets.length) return [];
  const value = (await agentValue(ctx, 1)).months[0]!;
  const today = businessDate(ctx.timeZone);
  const from = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  const { reach, branches, sales } = await withTenantTx(ctx.organizationId, async (tx) => ({
    reach: await reachBranchIdsInTx(tx, ctx),
    branches: await tx.branch.findMany({
      where: { organizationId: ctx.organizationId, archivedAt: null },
      select: { id: true, code: true, company: { select: { currency: true } } },
      orderBy: { code: "asc" },
    }),
    // Every branch's sales: the split is of the whole organization's target.
    sales: await tx.posOrder.groupBy({
      by: ["branchId"],
      where: {
        organizationId: ctx.organizationId,
        status: "PAID",
        businessDate: { gte: from, lte: new Date(`${today}T00:00:00Z`) },
      },
      _sum: { netAmount: true },
    }),
  }));
  const salesOf = new Map(
    sales.map((s) => [s.branchId, new Decimal(s._sum.netAmount?.toString() ?? "0")]),
  );
  const branchLines = new Map(
    value.byBranch.flatMap((b) => (b.branchId ? [[b.branchId, b.lines] as const] : [])),
  );
  return targets.map((t) => {
    const target = { amount: t.monthlyAmount!, currency: t.currency! };
    const byBranch = branchTargets({
      target,
      metric: t.metric,
      sales: branches
        .filter((b) => b.company.currency === target.currency)
        .map((b) => ({
          branchId: b.id,
          branch: b.code,
          sales: salesOf.get(b.id) ?? new Decimal(0),
        })),
      branchLines,
    }).filter((b) => reach === null || reach.includes(b.branchId));
    const lines = value.byAgent.find((a) => a.agent === t.agent)?.lines ?? [];
    const whole = reach === null ? targetProgress(target, t.metric, lines) : null;
    return {
      agent: t.agent,
      metric: t.metric,
      month: value.month,
      currency: target.currency,
      // The whole organization's, for those who see it.
      target: whole ? target.amount : null,
      achieved: whole?.achieved ?? null,
      percent: whole?.percent ?? null,
      met: whole?.met ?? null,
      /** Estimated shares by sales; achieved only where a branch's amount is recorded. */
      byBranch,
    };
  });
}
