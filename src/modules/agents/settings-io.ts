import "server-only";
import { z } from "zod";
import type { TenantContext } from "@/modules/tenancy/context";
import { businessRuleViolation, notFound, validationFailed } from "@/server/errors";
import {
  AGENT_KINDS,
  AUTONOMY_FOR,
  settingsSchema,
  type AgentKindCode,
  readSettings,
} from "./rules";
import { agentFormOptions, listAgents, updateAgent } from "./service";

/**
 * Agent settings for outside agents (DECISIONS.md ADR-160): the same settings
 * as the Agents page, through the same service (settings managers only, the
 * same validation, audit and "whoever switches it on lends it their access").
 * Warehouses, branches and suppliers (in supplier limits, ADR-171, and
 * branch exceptions, ADR-190) are named by their codes, never by record ids.
 */

type Settings = Record<string, unknown>;

/** Every agent's settings as an outside agent reads them. */
export async function agentSettingsView(ctx: TenantContext) {
  const [agents, options] = await Promise.all([listAgents(ctx), agentFormOptions(ctx)]);
  // The waste & expiry agent covers every warehouse; the others those with reorder rules.
  const whCode = new Map(
    [...options.stockWarehouses, ...options.warehouses].map((w) => [w.id, w.code]),
  );
  const brCode = new Map(options.branches.map((b) => [b.id, b.code]));
  const cnName = new Map(options.deliveryConnectors.map((c) => [c.id, c.name]));
  const spCode = new Map(options.suppliers.map((s) => [s.id, s.code]));
  const memberName = new Map(options.members.map((m) => [m.id, m.name]));
  return agents.map((a) => {
    const {
      warehouseIds,
      branchIds,
      supplierLimits,
      warehouseLimits,
      branchOverrides,
      connectorRates,
      ...rest
    } = a.settings as Settings & {
      connectorRates?: Array<{ connectorId: string; agreedCommissionPercent: number }>;
      warehouseIds?: string[];
      branchIds?: string[];
      branchOverrides?: Array<{ branchId: string } & Settings>;
      supplierLimits?: Array<{ supplierId: string; maxOrderAmount: string }>;
      warehouseLimits?: Array<{ warehouseId: string; maxOrderAmount: string }>;
    };
    return {
      agent: a.kind,
      enabled: a.enabled,
      autonomy: a.autonomy,
      offeredAutonomy: AUTONOMY_FOR[a.kind],
      runHour: a.runHour,
      runDays: a.runDays,
      extraRunHours: a.extraRunHours,
      // Reminders and closing, readably (ADR-217, ADR-218, ADR-229, ADR-233).
      reminders: (() => {
        const r = readSettings(a.kind, a.settings);
        return {
          remindAfterHours: r.escalateAfterHours,
          secondReminderAfterHours: r.escalateAfterHours * 2,
          closeUndecidedAfterDays: r.expireAfterDays,
          backup: r.escalateBackupUserId
            ? (memberName.get(r.escalateBackupUserId) ?? "a former member")
            : null,
        };
      })(),
      settings: {
        ...rest,
        ...(warehouseIds ? { warehouses: warehouseIds.flatMap((id) => whCode.get(id) ?? []) } : {}),
        ...(branchIds ? { branches: branchIds.flatMap((id) => brCode.get(id) ?? []) } : {}),
        // A platform's own agreed rate (ADR-207), by platform name.
        ...(connectorRates
          ? {
              connectorRates: connectorRates.flatMap((r) => {
                const platform = cnName.get(r.connectorId);
                return platform
                  ? [{ platform, agreedCommissionPercent: r.agreedCommissionPercent }]
                  : [];
              }),
            }
          : {}),
        // A branch's own settings (ADR-190), by branch code.
        ...(branchOverrides
          ? {
              branchOverrides: branchOverrides.flatMap(({ branchId, ...own }) => {
                const branch = brCode.get(branchId);
                return branch ? [{ branch, ...own }] : [];
              }),
            }
          : {}),
        ...(supplierLimits
          ? {
              supplierLimits: supplierLimits.flatMap((l) => {
                const supplier = spCode.get(l.supplierId);
                return supplier ? [{ supplier, maxOrderAmount: l.maxOrderAmount }] : [];
              }),
            }
          : {}),
        ...(warehouseLimits
          ? {
              warehouseLimits: warehouseLimits.flatMap((l) => {
                const warehouse = whCode.get(l.warehouseId);
                return warehouse ? [{ warehouse, maxOrderAmount: l.maxOrderAmount }] : [];
              }),
            }
          : {}),
      },
    };
  });
}

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    autonomy: z.string().optional(),
    runHour: z.number().int().min(0).max(23).optional(),
    runDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
    extraRunHours: z.array(z.number().int().min(0).max(23)).max(23).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/**
 * Change some of one agent's settings; what is not given stays as it is.
 * `settings.warehouses` / `settings.branches` take codes.
 */
export async function updateAgentSettings(ctx: TenantContext, kind: AgentKindCode, raw: unknown) {
  if (!AGENT_KINDS.includes(kind)) throw notFound("Agent");
  const parsed = patchSchema.safeParse(raw ?? {});
  if (!parsed.success) throw validationFailed(parsed.error);
  const patch = parsed.data;
  const [agents, options] = await Promise.all([listAgents(ctx), agentFormOptions(ctx)]);
  const current = agents.find((a) => a.kind === kind);
  if (!current) throw notFound("Agent");

  const allowed = new Set([...Object.keys(settingsSchema(kind).shape), "warehouses", "branches"]);
  const given = { ...(patch.settings ?? {}) };
  const unknown = Object.keys(given).filter(
    (k) => !allowed.has(k) || k === "warehouseIds" || k === "branchIds",
  );
  if (unknown.length)
    throw businessRuleViolation(
      "AGENT_SETTING_UNKNOWN",
      `Not a setting of this agent: ${unknown.join(", ")}`,
    );
  const byCode = (list: Array<{ id: string; code: string }>, codes: unknown, what: string) => {
    if (!Array.isArray(codes) || codes.some((c) => typeof c !== "string"))
      throw businessRuleViolation("AGENT_SETTING_UNKNOWN", `${what} must be a list of codes`);
    return (codes as string[]).map((c) => {
      const hit = list.find((x) => x.code === c);
      if (!hit) throw businessRuleViolation("AGENT_SETTING_UNKNOWN", `Unknown ${what}: ${c}`);
      return hit.id;
    });
  };
  const {
    warehouses,
    branches,
    supplierLimits,
    warehouseLimits,
    branchOverrides,
    connectorRates,
    ...plain
  } = given;
  const ratesByName = (raw: unknown) => {
    if (!Array.isArray(raw))
      throw businessRuleViolation("AGENT_SETTING_UNKNOWN", "connectorRates must be a list");
    return raw.map((l) => {
      const { platform, agreedCommissionPercent } = (l ?? {}) as Record<string, unknown>;
      const hit = options.deliveryConnectors.find((c) => c.name === platform);
      if (!hit)
        throw businessRuleViolation(
          "AGENT_SETTING_UNKNOWN",
          `Unknown platform: ${String(platform)}`,
        );
      return { connectorId: hit.id, agreedCommissionPercent };
    });
  };
  const overridesByCode = (raw: unknown) => {
    if (!Array.isArray(raw))
      throw businessRuleViolation("AGENT_SETTING_UNKNOWN", "branchOverrides must be a list");
    return raw.map((l) => {
      const { branch, ...own } = (l ?? {}) as Record<string, unknown>;
      const [branchId] = byCode(options.branches, [branch], "branch");
      return { branchId, ...own };
    });
  };
  const warehouseLimitsByCode = (raw: unknown) => {
    if (!Array.isArray(raw))
      throw businessRuleViolation("AGENT_SETTING_UNKNOWN", "warehouseLimits must be a list");
    return raw.map((l) => {
      const { warehouse, maxOrderAmount } = (l ?? {}) as Record<string, unknown>;
      const [warehouseId] = byCode(options.warehouses, [warehouse], "warehouse");
      return { warehouseId, maxOrderAmount };
    });
  };
  const limitsByCode = (raw: unknown) => {
    if (!Array.isArray(raw))
      throw businessRuleViolation("AGENT_SETTING_UNKNOWN", "supplierLimits must be a list");
    return raw.map((l) => {
      const { supplier, maxOrderAmount } = (l ?? {}) as Record<string, unknown>;
      const [supplierId] = byCode(options.suppliers, [supplier], "supplier");
      return { supplierId, maxOrderAmount };
    });
  };
  const settings: Settings = {
    ...(current.settings as Settings),
    ...plain,
    ...(warehouses !== undefined
      ? {
          warehouseIds: byCode(
            kind === "WASTE_EXPIRY" ? options.stockWarehouses : options.warehouses,
            warehouses,
            "warehouse",
          ),
        }
      : {}),
    ...(branches !== undefined ? { branchIds: byCode(options.branches, branches, "branch") } : {}),
    ...(supplierLimits !== undefined ? { supplierLimits: limitsByCode(supplierLimits) } : {}),
    ...(branchOverrides !== undefined ? { branchOverrides: overridesByCode(branchOverrides) } : {}),
    ...(connectorRates !== undefined ? { connectorRates: ratesByName(connectorRates) } : {}),
    ...(warehouseLimits !== undefined
      ? { warehouseLimits: warehouseLimitsByCode(warehouseLimits) }
      : {}),
  };
  await updateAgent(ctx, kind, {
    enabled: patch.enabled ?? current.enabled,
    autonomy: patch.autonomy ?? current.autonomy,
    runHour: patch.runHour ?? current.runHour,
    runDays: patch.runDays ?? current.runDays,
    extraRunHours: patch.extraRunHours ?? current.extraRunHours,
    settings,
  });
  return (await agentSettingsView(ctx)).find((a) => a.agent === kind)!;
}
