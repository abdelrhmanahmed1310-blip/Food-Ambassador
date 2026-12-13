import "server-only";
import { Decimal } from "@/lib/decimal";
import { assertPermission } from "@/modules/access/authorize";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation } from "@/server/errors";
import { LIMIT_WINDOW_DAYS, risePercent, suggestLimit, type SizedDecision } from "./limit-rules";
import { readSettings, type AgentKindCode } from "./rules";
import { listAgents } from "./service";
import { updateAgentSettings } from "./settings-io";

/**
 * Limits suggested from approval history (DECISIONS.md ADR-176), for
 * settings managers: the replenishment agent's per-order amount and the menu
 * & margin agent's price-rise percent. Only suggestions; accepting one saves
 * it through the same settings service as the Agents page.
 */

export type LimitSetting = "maxOrderAmount" | "maxIncreasePercent";

export interface AgentLimitSuggestion {
  agent: AgentKindCode;
  setting: LimitSetting;
  current: string;
  suggested: string;
  approved: number;
  highestApproved: string;
  lowestWrongAmount: string | null;
  windowDays: number;
}

const DAY = 86_400_000;

export async function agentLimitSuggestions(
  ctx: TenantContext,
  now = new Date(),
): Promise<AgentLimitSuggestion[]> {
  assertPermission(ctx.grants, "org.settings.manage");
  const since = new Date(now.getTime() - LIMIT_WINDOW_DAYS * DAY);
  const rows = await withTenantTx(ctx.organizationId, (tx) =>
    tx.agentProposal.findMany({
      where: {
        organizationId: ctx.organizationId,
        kind: { in: ["PURCHASE_ORDER", "PRICE_CHANGE"] },
        decidedAt: { gte: since },
        OR: [{ status: "APPROVED", actedByAgent: false }, { status: "REJECTED" }],
      },
      select: { kind: true, status: true, rejectionReason: true, detail: true },
    }),
  );
  const decisions = (kind: string, value: (d: Record<string, unknown>) => Decimal | null) =>
    rows.flatMap((r): SizedDecision[] => {
      if (r.kind !== kind) return [];
      const v = value(r.detail as Record<string, unknown>);
      return v
        ? [
            {
              value: v,
              approved: r.status === "APPROVED",
              wrongAmount: r.rejectionReason === "WRONG_AMOUNT",
            },
          ]
        : [];
    });
  const orders = suggestLimit(
    decisions("PURCHASE_ORDER", (d) =>
      d.currency === ctx.baseCurrency &&
      typeof d.total === "string" &&
      /^\d+(\.\d+)?$/.test(d.total)
        ? new Decimal(d.total)
        : null,
    ),
  );
  const rises = suggestLimit(
    decisions("PRICE_CHANGE", (d) =>
      typeof d.price === "string" && typeof d.newPrice === "string"
        ? risePercent(d.price, d.newPrice)
        : null,
    ),
  );
  const agents = await listAgents(ctx);
  const out: AgentLimitSuggestion[] = [];
  const add = (
    agent: AgentKindCode,
    setting: LimitSetting,
    s: ReturnType<typeof suggestLimit>,
    places: number,
  ) => {
    if (!s) return;
    const settings = readSettings(agent, agents.find((a) => a.kind === agent)?.settings) as Record<
      string,
      unknown
    >;
    const current = new Decimal(String(settings[setting] ?? "0"));
    const suggested = s.limit.toDecimalPlaces(places, Decimal.ROUND_DOWN);
    if (suggested.eq(current)) return;
    out.push({
      agent,
      setting,
      current: current.toFixed(places),
      suggested: suggested.toFixed(places),
      approved: s.approved,
      highestApproved: s.highestApproved
        .toDecimalPlaces(places, Decimal.ROUND_DOWN)
        .toFixed(places),
      lowestWrongAmount: s.lowestWrongAmount
        ? s.lowestWrongAmount.toDecimalPlaces(places, Decimal.ROUND_DOWN).toFixed(places)
        : null,
      windowDays: LIMIT_WINDOW_DAYS,
    });
  };
  add("REPLENISHMENT", "maxOrderAmount", orders, 2);
  add("MENU_MARGIN", "maxIncreasePercent", rises, 1);
  return out;
}

/** Accept the current suggestion for an agent: saved like any settings change, audited. */
export async function applyLimitSuggestion(ctx: TenantContext, agent: AgentKindCode) {
  const s = (await agentLimitSuggestions(ctx)).find((x) => x.agent === agent);
  if (!s)
    throw businessRuleViolation(
      "NO_LIMIT_SUGGESTION",
      "There is no suggested limit for this agent",
    );
  const value = s.setting === "maxIncreasePercent" ? Number(s.suggested) : s.suggested;
  await updateAgentSettings(ctx, agent, { settings: { [s.setting]: value } });
  return s;
}
