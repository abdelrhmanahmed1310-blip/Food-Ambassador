import "server-only";
import { Decimal } from "@/lib/decimal";
import { canSeeUsage, usageReport } from "@/modules/analytics/usage";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import type { NewProposal } from "./replenishment";
import type { Finding, UsageVarianceSettings } from "./rules";
import {
  EXAMPLES,
  judgeWarehouse,
  varianceFollowUp,
  type VarianceLine,
} from "./usage-variance-rules";

/**
 * The usage variance agent (DECISIONS.md ADR-271). Over the last days ending
 * yesterday it reads the usage report (ADR-269) as its person sees it and,
 * per warehouse, reports products that lost more than its percent and value
 * without a reason, products used but not counted, and stock found beyond
 * what was expected. One follow-up per warehouse — what to recount and what
 * to check — keyed to the warehouse so it is not proposed again while open.
 * It changes no record.
 */

export function canRunUsageVariance(ctx: TenantContext) {
  return canSeeUsage(ctx);
}

export async function runUsageVariance(
  ctx: TenantContext,
  settings: UsageVarianceSettings,
  count: () => void,
  now = new Date(),
) {
  const to = addDays(businessDate(ctx.timeZone, now), -1);
  const from = addDays(to, -(settings.periodDays - 1));
  const report = await usageReport(ctx, { from, to });
  count();
  const minValue = new Decimal(settings.minValue);
  const findings: Finding[] = [];
  const proposals: NewProposal[] = [];
  const byWarehouse = new Map<string, typeof report.lines>();
  for (const l of report.lines)
    byWarehouse.set(l.warehouse.id, [...(byWarehouse.get(l.warehouse.id) ?? []), l]);

  let products = 0;
  for (const w of report.warehouses) {
    const lines = byWarehouse.get(w.id) ?? [];
    if (!lines.length) continue;
    products += lines.length;
    const input: VarianceLine[] = lines.map((l) => ({
      sku: l.product.sku,
      variancePercent: l.quantities.variancePercent,
      unexplainedValue: l.value.unexplained,
      theoreticalValue: l.value.theoretical,
      counted: l.lastCountedAt !== null,
    }));
    const r = judgeWarehouse(input, { variancePercent: settings.variancePercent, minValue });
    const examples = (xs: readonly VarianceLine[]) =>
      xs
        .slice(0, EXAMPLES)
        .map((x) => x.sku)
        .join(", ");
    const link = `reports/usage?from=${from}&to=${to}`;
    if (r.high.length)
      findings.push({
        severity: "WARNING",
        code: "USAGE_LOSS_HIGH",
        params: {
          warehouse: w.code,
          count: r.high.length,
          loss: r.loss.toFixed(2),
          currency: report.currency,
          percent: String(settings.variancePercent),
          examples: examples(r.high),
        },
        link,
      });
    if (r.notCounted.length)
      findings.push({
        severity: "INFO",
        code: "USAGE_NOT_COUNTED",
        params: { warehouse: w.code, count: r.notCounted.length, examples: examples(r.notCounted) },
        link,
      });
    if (r.gains.length)
      findings.push({
        severity: "INFO",
        code: "USAGE_GAIN",
        params: { warehouse: w.code, count: r.gains.length, examples: examples(r.gains) },
        link,
      });
    // A follow-up when money went missing; uncounted use alone only reports.
    if (r.high.length || r.gains.length)
      proposals.push({
        kind: "FOLLOW_UP",
        title: `${w.code} · ${from} – ${to} · ${r.high.length} high, ${r.gains.length} found`.slice(
          0,
          200,
        ),
        detail: {
          agentKind: "USAGE_VARIANCE",
          warehouseId: w.id,
          from,
          to,
          nextStep: {
            kind: "CHECK",
            ...varianceFollowUp({
              warehouse: w.code,
              from,
              to,
              currency: report.currency,
              ...r,
            }),
          },
        },
        warehouseId: w.id,
        // One open follow-up per warehouse.
        entityType: "warehouse_usage",
        entityId: w.id,
      });
  }
  if (report.missingRates.length)
    findings.push({
      severity: "INFO",
      code: "USAGE_MISSING_RATES",
      params: { currencies: report.missingRates.join(", ") },
      link: "purchasing/exchange-rates",
    });

  return {
    summary: { from, to, warehouses: byWarehouse.size, products, currency: report.currency },
    findings,
    proposals,
  };
}
