import "server-only";
import { hasPermission } from "@/modules/access/authorize";
import { customerStatsInTx } from "@/modules/crm/segments";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { NewProposal } from "./replenishment";
import type { Finding, WinBackSettings } from "./rules";
import { REGULAR_WINDOW_DAYS, lapsedRegulars, lapsedRules } from "./win-back-rules";

/**
 * The customer win-back agent (DECISIONS.md ADR-182), for whoever manages
 * customers: regulars (at least N paid orders in the last 365 days) whose
 * last visit is between the lapsed and lost days, how many agreed to
 * receive offers, and what they spent. When a message is set in its
 * settings and someone is reachable, it proposes a win-back campaign: on
 * approval a segment with exactly these conditions and a draft campaign on
 * it are made. Launching stays a person's, and waits for a messaging
 * provider (ADR-119). It never writes the message itself.
 */

export function canRunWinBack(ctx: TenantContext) {
  return hasPermission(ctx.grants, "customers.manage");
}

export async function runWinBack(
  ctx: TenantContext,
  settings: WinBackSettings,
  count: () => void,
  now = new Date(),
) {
  const org = ctx.organizationId;
  const today = businessDate(ctx.timeZone, now);
  const rules = lapsedRules(settings);
  return withTenantTx(org, async (tx) => {
    const stats = await customerStatsInTx(tx, ctx, REGULAR_WINDOW_DAYS);
    count();
    const r = lapsedRegulars(stats, rules, today);
    const findings: Finding[] = [];
    const proposals: NewProposal[] = [];
    if (r.count === 0) return { summary: { lapsed: 0, reachable: 0 }, findings, proposals };
    findings.push({
      severity: "WARNING",
      code: "LAPSED_REGULARS",
      params: {
        count: r.count,
        reachable: r.reachable,
        spend: r.spend.toFixed(2),
        currency: ctx.baseCurrency,
        lapsedDays: settings.lapsedDays,
        lostDays: settings.lostDays,
        minOrders: settings.minOrders,
      },
      link: "pos/customers/segments",
    });
    const message = settings.message;
    const ready = message && (settings.channel !== "EMAIL" || settings.subject);
    if (!ready) {
      findings.push({
        severity: "INFO",
        code: "WIN_BACK_MESSAGE_MISSING",
        params: {},
        link: "agents",
      });
      return { summary: { lapsed: r.count, reachable: r.reachable }, findings, proposals };
    }
    if (r.reachable === 0)
      return { summary: { lapsed: r.count, reachable: 0 }, findings, proposals };
    // One at a time: not while one is open, nor for 30 days after one was taken on.
    const already = await tx.agentProposal.count({
      where: {
        organizationId: org,
        kind: "WIN_BACK_CAMPAIGN",
        OR: [
          { status: "OPEN" },
          {
            status: "APPROVED",
            decidedAt: { gte: new Date(`${addDays(today, -30)}T00:00:00Z`) },
          },
        ],
      },
    });
    if (!already)
      proposals.push({
        kind: "WIN_BACK_CAMPAIGN",
        title: `${r.count} · ${settings.lapsedDays}–${settings.lostDays}`,
        detail: {
          count: r.count,
          reachable: r.reachable,
          spend: r.spend.toFixed(2),
          currency: ctx.baseCurrency,
          lapsedDays: settings.lapsedDays,
          lostDays: settings.lostDays,
          minOrders: settings.minOrders,
          channel: settings.channel,
          subject: settings.subject,
          message,
          day: today,
        },
      });
    return { summary: { lapsed: r.count, reachable: r.reachable }, findings, proposals };
  });
}
