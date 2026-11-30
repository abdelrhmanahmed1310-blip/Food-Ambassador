import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Alert, Badge, Card, PageHeader } from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { AGENT_KINDS, type AgentKindCode } from "@/modules/agents/rules";
import { previewAgent } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { AppError } from "@/server/errors";

/** What an agent would find and propose now with its saved settings; nothing is saved (ADR-185). */
export default async function AgentPreviewPage({
  params,
}: PageProps<"/o/[orgSlug]/agents/preview/[kind]">) {
  const { orgSlug, kind } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "org.settings.manage")) notFound();
  if (!(AGENT_KINDS as readonly string[]).includes(kind)) notFound();
  const t = await getTranslations("agents");
  const base = `/o/${orgSlug}`;
  let result: Awaited<ReturnType<typeof previewAgent>> | null = null;
  let refused: string | null = null;
  try {
    result = await previewAgent(ctx, kind as AgentKindCode);
  } catch (error) {
    if (error instanceof AppError && error.code === "BUSINESS_RULE_VIOLATION")
      refused = error.message;
    else throw error;
  }
  const tone = { CRITICAL: "danger", WARNING: "warning", INFO: "neutral" } as const;
  return (
    <>
      <PageHeader
        title={t("previewTitle", { agent: t(`kinds.${kind as AgentKindCode}.name`) })}
        description={t("previewIntro")}
      />
      <div className="space-y-6">
        <p className="text-sm">
          <Link href={`${base}/agents`} className="text-primary hover:underline">
            {t("previewBack")}
          </Link>
        </p>
        {refused ? (
          <Alert tone="error">{t("previewRefused")}</Alert>
        ) : result ? (
          <>
            <Card title={t("findingsLabel")}>
              {result.findings.length === 0 ? (
                <p className="text-muted text-sm">{t("noFindings")}</p>
              ) : (
                <ul className="space-y-2 text-sm" data-testid="preview-findings">
                  {result.findings.map((f, i) => (
                    <li key={i} className="flex flex-wrap items-baseline gap-2">
                      <Badge tone={tone[f.severity]}>{t(`severity.${f.severity}`)}</Badge>
                      <span>{t(`findings.${f.code as "NO_SALES"}`, f.params)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title={t("previewProposals")}>
              {result.proposals.length === 0 ? (
                <p className="text-muted text-sm">{t("previewNoProposals")}</p>
              ) : (
                <ul className="divide-border divide-y text-sm" data-testid="preview-proposals">
                  {result.proposals.map((p, i) => (
                    <li key={i} className="py-1">
                      <Badge tone="neutral">{t(`proposalKinds.${p.kind as "PRICE_CHANGE"}`)}</Badge>{" "}
                      <span className="ltr-value">{p.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <p className="text-muted text-xs">{t("previewNote")}</p>
          </>
        ) : null}
      </div>
    </>
  );
}
