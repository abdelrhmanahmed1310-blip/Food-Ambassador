import "server-only";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import { goLiveSteps } from "@/modules/agents/go-live-rules";
import { goLiveFacts } from "@/modules/agents/go-live";
import { actorOf, recordAudit } from "@/modules/audit/service";
import {
  cleanEntries,
  dependencyProblems,
  isSwitchableModule,
  moduleEntry,
  MODULES,
} from "@/modules/features/registry";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, validationFailed } from "@/server/errors";
import {
  goLiveChecks,
  profileSchema,
  recommendedAgents,
  recommendedFigures,
  recommendedModules,
  roadmap,
  type Industry,
} from "./rules";

/**
 * The onboarding wizard (DECISIONS.md ADR-315). Settings managers
 * (org.settings.manage) tell the app about the business; the app recommends
 * modules, agents, figures and a 30-day roadmap from it. Applying switches
 * recommended modules on and, only when asked, hides the others (Settings →
 * Modules, ADR-137: no data is touched and it can be undone there). Agents are
 * recommended, never switched on here, since a plan may charge for each.
 */

export const canEditBusinessProfile = (ctx: TenantContext) =>
  hasPermission(ctx.grants, "org.settings.manage");

/** Modules the wizard may recommend or hide: never the organization's own settings and general functions. */
const NEVER_HIDDEN = new Set(["general", "settings"]);
const wizardModules = () =>
  MODULES.filter((m) => isSwitchableModule(m) && !NEVER_HIDDEN.has(m.key));

export async function getBusinessProfile(ctx: TenantContext) {
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.businessProfile.findUnique({ where: { organizationId: ctx.organizationId } }),
  );
}

/** Save the answers; `complete` marks the wizard finished (it stays editable). */
export async function saveBusinessProfile(
  ctx: TenantContext,
  rawInput: unknown,
  complete: boolean,
) {
  assertPermission(ctx.grants, "org.settings.manage");
  const parsed = profileSchema.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  const data = {
    industry: v.industry,
    countries: v.countries,
    employeesBand: v.employeesBand ?? null,
    locations: v.locations ?? null,
    revenueBand: v.revenueBand ?? null,
    productCategories: v.productCategories,
    operatingModels: v.operatingModels,
    existingSystems: v.existingSystems,
    challenges: v.challenges,
    certifications: v.certifications,
    priorities: v.priorities,
    updatedByUserId: ctx.userId,
  };
  return withTenantTx(ctx.organizationId, async (tx) => {
    const before = await tx.businessProfile.findUnique({
      where: { organizationId: ctx.organizationId },
      select: { completedAt: true },
    });
    const completedAt = before?.completedAt ?? (complete ? new Date() : null);
    const p = await tx.businessProfile.upsert({
      where: { organizationId: ctx.organizationId },
      create: { organizationId: ctx.organizationId, ...data, completedAt },
      update: { ...data, completedAt },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "business_profile.saved",
      entityType: "business_profile",
      entityId: p.id,
      changes: { ...v, complete },
    });
    return p;
  });
}

/** The recommendations and the roadmap for the saved profile, with what is already in place. */
export async function businessProfilePlan(ctx: TenantContext) {
  const profile = await getBusinessProfile(ctx);
  if (!profile) return null;
  const p = {
    industry: profile.industry as Industry,
    employeesBand: (profile.employeesBand ?? undefined) as Parameters<
      typeof recommendedModules
    >[0]["employeesBand"],
    challenges: profile.challenges as Parameters<typeof recommendedAgents>[0]["challenges"],
  };
  const [facts, state] = await Promise.all([
    goLiveFacts(ctx),
    withTenantTx(ctx.organizationId, async (tx) => {
      const o = ctx.organizationId;
      const [org, agents, requirements, schedules] = await Promise.all([
        tx.organization.findUniqueOrThrow({
          where: { id: o },
          select: { disabledFeatures: true, planLockedFeatures: true },
        }),
        tx.agent.findMany({ where: { organizationId: o, enabled: true }, select: { kind: true } }),
        tx.regulatoryRequirement.count({ where: { organizationId: o, status: "VERIFIED" } }),
        tx.checklistSchedule.count({ where: { organizationId: o, archivedAt: null } }),
      ]);
      return {
        disabled: new Set(org.disabledFeatures),
        planLocked: new Set(org.planLockedFeatures),
        agentsOn: new Set(agents.map((a) => a.kind)),
        requirements,
        schedules,
      };
    }),
  ]);
  const modules = recommendedModules(p);
  const switchable = wizardModules().map((m) => m.key);
  const steps = goLiveSteps(facts, goLiveChecks(p));
  return {
    profile,
    modules: switchable.map((key) => ({
      key,
      recommended: modules.includes(key),
      // Left out of the plan (ADR-317): applying cannot switch it on.
      notInPlan: state.planLocked.has(moduleEntry(key)),
      on: !state.disabled.has(moduleEntry(key)),
    })),
    agents: recommendedAgents(p).map((kind) => ({ kind, on: state.agentsOn.has(kind) })),
    figures: recommendedFigures(p),
    roadmap: roadmap(
      p.industry,
      steps.map((s) => ({ step: s.step, done: s.done, link: s.link })),
      {
        profileComplete: profile.completedAt !== null,
        requirements: state.requirements,
        agentsOn: state.agentsOn.size,
        schedules: state.schedules,
      },
    ),
  };
}

/**
 * Switch the recommended modules on; with `hideOthers`, switch the other
 * switchable modules off. Nothing else changes, and Settings → Modules can
 * undo it.
 */
export async function applyModuleRecommendation(ctx: TenantContext, hideOthers: boolean) {
  assertPermission(ctx.grants, "org.settings.manage");
  const profile = await getBusinessProfile(ctx);
  if (!profile) throw businessRuleViolation("PROFILE_MISSING", "Tell us about the business first");
  const wanted = new Set(
    recommendedModules({
      industry: profile.industry as Industry,
      employeesBand: (profile.employeesBand ?? undefined) as Parameters<
        typeof recommendedModules
      >[0]["employeesBand"],
    }),
  );
  return withTenantTx(ctx.organizationId, async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: ctx.organizationId },
      select: { disabledFeatures: true, planLockedFeatures: true },
    });
    const entries = new Set(org.disabledFeatures);
    const planLocked = new Set(org.planLockedFeatures);
    for (const m of wizardModules()) {
      if (wanted.has(m.key)) entries.delete(moduleEntry(m.key));
      else if (hideOthers) entries.add(moduleEntry(m.key));
    }
    // Functions elsewhere that need a hidden module (e.g. the food cost report
    // needs recipes) are hidden with it; a function that needs one switched
    // back on comes back on.
    for (let round = 0; round < 5; round++) {
      const problems = dependencyProblems(new Set(cleanEntries(entries)));
      if (problems.length === 0) break;
      for (const [needs, required] of problems)
        if (hideOthers) entries.add(needs);
        else {
          entries.delete(required);
          const owner = MODULES.find((m) => m.features.some((f) => f.key === required));
          if (owner) entries.delete(moduleEntry(owner.key));
        }
    }
    // Modules left out of the plan stay off (ADR-317).
    for (const e of planLocked) entries.add(e);
    const disabled = cleanEntries(entries);
    const problems = dependencyProblems(new Set(disabled));
    if (problems.length > 0)
      throw businessRuleViolation(
        "FEATURE_REQUIRED",
        "A function that stays on needs one that would be switched off",
        { pairs: problems.map(([f, r]) => `${f}>${r}`).join(",") },
      );
    const was = new Set(org.disabledFeatures);
    const now = new Set(disabled);
    const switchedOff = disabled.filter((e) => !was.has(e));
    const switchedOn = org.disabledFeatures.filter((e) => !now.has(e));
    if (switchedOff.length || switchedOn.length) {
      await tx.organization.update({
        where: { id: ctx.organizationId },
        data: { disabledFeatures: disabled },
      });
      await recordAudit(tx, actorOf(ctx), {
        action: "organization.features_changed",
        entityType: "organization",
        entityId: ctx.organizationId,
        changes: { switchedOff, switchedOn, from: "business_profile" },
      });
    }
    return { switchedOff, switchedOn };
  });
}
