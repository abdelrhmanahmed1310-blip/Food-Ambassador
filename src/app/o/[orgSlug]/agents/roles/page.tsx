import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { canSeeRoles, listRoles } from "@/modules/agents/roles-service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** The virtual management team: 18 roles over the task agents (ADR-324). */
export default async function AgentRolesPage({ params }: PageProps<"/o/[orgSlug]/agents/roles">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeRoles(ctx)) notFound();
  const [t, ta, roles] = await Promise.all([
    getTranslations("agentRoles"),
    getTranslations("agents"),
    listRoles(ctx),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <p className="text-muted mb-4 text-sm">{t("guardrails")}</p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="agent-roles">
        {roles.map((r) => (
          <Card key={r.key} title={r.name ?? t(`roles.${r.key}.name`)}>
            <div className="space-y-2 text-sm">
              <p className="text-muted">{t(`roles.${r.key}.scope`)}</p>
              <p className="flex flex-wrap gap-1">
                {r.agentsTotal === 0 ? (
                  <Badge tone="muted">{t("analysisOnly")}</Badge>
                ) : (
                  r.agents.map((a) => (
                    <Badge key={a.kind} tone={a.enabled ? "success" : "neutral"}>
                      {ta(`kinds.${a.kind}.name`)}
                    </Badge>
                  ))
                )}
                {!r.enabled ? <Badge tone="warning">{t("paused")}</Badge> : null}
              </p>
              <p className="text-muted text-xs">
                {[
                  r.manager ? t("managerLine", { name: r.manager }) : t("noManager"),
                  t("waitingLine", { count: r.waiting }),
                  t("recommendationsLine", { count: r.openRecommendations }),
                  t("notesLine", { count: r.notes }),
                ].join(" · ")}
              </p>
              <Link
                href={`/o/${orgSlug}/agents/roles/${r.key}`}
                className="text-primary hover:underline"
              >
                {t("open")}
              </Link>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
