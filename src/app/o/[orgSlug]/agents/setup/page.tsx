import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { agentReadiness } from "@/modules/agents/readiness";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** What each agent still needs before it can do its work (ADR-243). */
export default async function AgentSetupPage({ params }: PageProps<"/o/[orgSlug]/agents/setup">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "org.settings.manage")) notFound();
  const [t, format, agents] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    agentReadiness(ctx),
  ]);
  const ready = agents.filter((a) => a.ready).length;
  return (
    <>
      <PageHeader
        title={t("setupTitle")}
        description={t("setupIntro", { ready, total: agents.length })}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        {agents.map((a) => (
          <Card key={a.kind} title={t(`kinds.${a.kind}.name`)}>
            <div className="space-y-3" data-testid={`setup-${a.kind}`}>
              <p className="flex flex-wrap gap-2 text-sm">
                {a.enabled ? (
                  <Badge tone="success">{t("on")}</Badge>
                ) : (
                  <Badge tone="neutral">{t("off")}</Badge>
                )}
                {a.ready ? (
                  <Badge tone="success">{t("setupReady")}</Badge>
                ) : (
                  <Badge tone="warning">{t("setupNotReady")}</Badge>
                )}
              </p>
              <ul className="space-y-2 text-sm">
                {a.checks.map((c) => (
                  <li key={c.key} className="flex items-start gap-2">
                    <span
                      aria-hidden
                      className={c.ok ? "text-success" : c.required ? "text-danger" : "text-muted"}
                    >
                      {c.ok ? "✓" : c.required ? "✗" : "–"}
                    </span>
                    <span className="flex-1">
                      <span className="font-medium">
                        {t(`setupChecks.${c.key}.label`)}
                        {c.count !== undefined && c.ok ? ` (${format.number(c.count)})` : ""}
                      </span>
                      <span className="sr-only">
                        {" — "}
                        {c.ok ? t("setupOk") : c.required ? t("setupMissing") : t("setupOptional")}
                      </span>
                      {!c.ok ? (
                        <span className="text-muted block">
                          {t(
                            `setupChecks.${c.key}.${c.key === "ACCESS" && !a.enabled ? "fixOff" : "fix"}`,
                          )}{" "}
                          <Link
                            href={`/o/${orgSlug}/${c.link}`}
                            className="text-primary hover:underline"
                          >
                            {t("setupOpen")}
                          </Link>
                          {c.required ? null : ` · ${t("setupOptional")}`}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
              {a.ready && !a.enabled ? (
                <Link
                  href={`/o/${orgSlug}/agents/preview/${a.kind}`}
                  className="text-primary inline-block text-sm hover:underline"
                >
                  {t("setupPreview")}
                </Link>
              ) : null}
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
