import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ApplyModulesForm, BusinessProfileForm } from "@/components/business-profile/forms";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { canEditBusinessProfile, businessProfilePlan } from "@/modules/business-profile/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { applyModulesAction, saveProfileAction } from "./actions";

/** The onboarding wizard: the business profile and what it recommends (ADR-315). */
export default async function OnboardingPage({
  params,
}: PageProps<"/o/[orgSlug]/settings/business-profile">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canEditBusinessProfile(ctx)) notFound();
  const [t, tAll, plan] = await Promise.all([
    getTranslations("businessProfile"),
    getTranslations(),
    businessProfilePlan(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const p = plan?.profile;
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("profileTitle")}>
          <BusinessProfileForm
            action={saveProfileAction.bind(null, orgSlug)}
            currency={ctx.baseCurrency}
            defaults={
              p
                ? {
                    industry: p.industry,
                    countries: p.countries,
                    employeesBand: p.employeesBand,
                    locations: p.locations,
                    revenueBand: p.revenueBand,
                    productCategories: p.productCategories,
                    operatingModels: p.operatingModels,
                    existingSystems: p.existingSystems,
                    challenges: p.challenges,
                    certifications: p.certifications,
                    priorities: p.priorities,
                  }
                : {}
            }
          />
          <p className="text-muted mt-3 text-xs">
            {t("languageCurrency")}{" "}
            <Link href={`${base}/settings/organization`} className="text-primary hover:underline">
              {t("organizationSettings")}
            </Link>
          </p>
        </Card>

        {plan ? (
          <>
            <Card title={t("roadmapTitle")}>
              <p className="text-muted mb-3 text-sm">{t("roadmapHint")}</p>
              <div className="grid gap-4 md:grid-cols-2" data-testid="roadmap">
                {([1, 2, 3, 4] as const).map((w) => (
                  <div key={w}>
                    <h3 className="mb-2 text-sm font-semibold">{t("week", { n: w })}</h3>
                    <ul className="space-y-1 text-sm">
                      {plan.roadmap
                        .filter((r) => r.week === w)
                        .map((r) => (
                          <li
                            key={r.kind === "STEP" ? r.step : r.task}
                            className="flex items-start gap-2"
                          >
                            <span
                              aria-hidden="true"
                              className={r.done ? "text-success" : "text-muted"}
                            >
                              {r.done ? "\u2713" : "\u25cb"}
                            </span>
                            <Link
                              href={`${base}/${r.link}`}
                              className={
                                r.done ? "text-muted line-through" : "text-primary hover:underline"
                              }
                            >
                              {r.kind === "STEP" ? t(`steps.${r.step}`) : t(`tasks.${r.task}`)}
                            </Link>
                            <span className="sr-only">{r.done ? t("done") : t("toDo")}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            </Card>

            <Card title={t("modulesTitle")}>
              <p className="text-muted mb-3 text-sm">{t("modulesHint")}</p>
              <ul
                className="mb-4 grid gap-2 text-sm sm:grid-cols-2"
                data-testid="module-recommendations"
              >
                {plan.modules.map((m) => (
                  <li key={m.key} className="flex flex-wrap items-center gap-2">
                    <span>{tAll(`features.modules.${m.key}` as "features.modules.safety")}</span>
                    {m.recommended ? <Badge tone="success">{t("recommended")}</Badge> : null}
                    {m.notInPlan ? <Badge tone="warning">{t("notInPlan")}</Badge> : null}
                    <Badge tone={m.on ? "neutral" : "muted"}>
                      {m.on ? t("moduleOn") : t("moduleOff")}
                    </Badge>
                  </li>
                ))}
              </ul>
              <ApplyModulesForm action={applyModulesAction.bind(null, orgSlug)} />
            </Card>

            <Card title={t("agentsTitle")}>
              <p className="text-muted mb-3 text-sm">{t("agentsHint")}</p>
              <ul className="space-y-2 text-sm" data-testid="agent-recommendations">
                {plan.agents.map((a) => (
                  <li key={a.kind} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">
                      {tAll(`agents.kinds.${a.kind}.name` as "agents.kinds.REPLENISHMENT.name")}
                    </span>
                    <Badge tone={a.on ? "success" : "muted"}>
                      {a.on ? t("agentOn") : t("agentOff")}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm">
                <Link href={`${base}/agents`} className="text-primary hover:underline">
                  {t("openAgents")}
                </Link>
              </p>
            </Card>

            <Card title={t("figuresTitle")}>
              <p className="text-muted mb-3 text-sm">{t("figuresHint")}</p>
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {plan.figures.map((k) => (
                  <li key={k}>
                    {tAll(`controlTower.tiles.${k}.label` as "controlTower.tiles.FOOD_COST.label")}
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm">
                <Link href={`${base}/control-tower`} className="text-primary hover:underline">
                  {t("openControlTower")}
                </Link>
              </p>
            </Card>

            <Card title={t("jurisdictionsTitle")}>
              <p className="text-sm">
                {t("jurisdictionsHint", { countries: plan.profile.countries.join(", ") })}
              </p>
              <p className="mt-3 text-sm">
                <Link
                  href={`${base}/food-safety/requirements`}
                  className="text-primary hover:underline"
                >
                  {t("openRequirements")}
                </Link>
              </p>
            </Card>
          </>
        ) : null}
      </div>
    </>
  );
}
