import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { getHubRequest } from "@/modules/agents/hub";
import type { Finding } from "@/modules/agents/hub-rules";
import { canPropose } from "@/modules/recommendations/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { AppError } from "@/server/errors";

const STATUS_TONE = { FOUND: "warning", NOTHING: "neutral", PAUSED: "muted" } as const;

/** One Hub request: each role's findings, the plan, and what came of it (ADR-325). */
export default async function HubRequestPage({
  params,
}: PageProps<"/o/[orgSlug]/agents/hub/[requestId]">) {
  const { orgSlug, requestId } = await params;
  const ctx = await requireTenant(orgSlug);
  const data = await getHubRequest(ctx, requestId).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const [t, tr, ta, tatt, trec, format] = await Promise.all([
    getTranslations("hub"),
    getTranslations("agentRoles"),
    getTranslations("agents"),
    getTranslations("attention"),
    getTranslations("recommendations"),
    getFormatter(),
  ]);
  const { request, steps, followUps, tried } = data;
  const base = `/o/${orgSlug}`;
  const roleName = (k: string) => tr(`roles.${k as "FOOD_COST"}.name`);
  const label = (f: Finding): string => {
    switch (f.type) {
      case "PROPOSAL":
        return `${ta(`kinds.${f.agent as "REPLENISHMENT"}.name`)}: ${f.title}`;
      case "ATTENTION":
        return tatt(`items.${f.key}` as never, { count: f.count } as never);
      case "RECOMMENDATION":
        return `${f.number} — ${f.issue} (${trec(`stages.${f.stage as "IN_PROGRESS"}`)})`;
      case "NOTE":
        return f.body;
    }
  };
  const href = (f: Finding) =>
    f.type === "PROPOSAL"
      ? `${base}/agents/inbox`
      : f.type === "ATTENTION"
        ? `${base}${f.href.startsWith("/") ? "" : "/"}${f.href}`
        : f.type === "RECOMMENDATION"
          ? `${base}/recommendations/${f.id}`
          : null;
  const found = steps.filter((s) => s.status === "FOUND");
  const records = found.flatMap((s) =>
    s.findings
      .filter((f) => f.basis === "RECORD")
      .map((f) => `${roleName(s.roleKey)}: ${label(f)}`),
  );
  const subject = request.question ?? t(`topics.${request.topic as "GENERAL"}`);
  const draft = new URLSearchParams({
    issue: subject.slice(0, 300),
    evidence: records.join("; ").slice(0, 1500),
    evidencePath: `agents/hub/${request.id}`,
    evidenceLabel: request.number,
    source: "HUB",
    sourceRef: request.number,
    ...(request.leadRole ? { ownerRole: request.leadRole } : {}),
  });
  return (
    <>
      <PageHeader title={`${request.number} — ${subject}`} description={t("requestIntro")} />
      <div className="space-y-6">
        <p className="text-muted text-sm">
          {t(`routed.${request.routedBy as "CHOSEN"}`, {
            topic: t(`topics.${request.topic as "GENERAL"}`),
          })}{" "}
          ·{" "}
          {t("asAt", {
            date: format.dateTime(request.createdAt, {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: ctx.timeZone,
            }),
          })}
        </p>
        <p className="text-muted text-xs">{t("method")}</p>

        <Card title={t("planTitle")}>
          <div data-testid="hub-plan" className="space-y-2 text-sm">
            {found.length === 0 ? (
              <p>{t("nothingFound")}</p>
            ) : (
              <>
                <p>{t("planSummary", { roles: found.length, findings: records.length })}</p>
                {request.leadRole ? (
                  <p>{t("leadRole", { role: roleName(request.leadRole) })}</p>
                ) : null}
                <p className="text-muted text-xs">{t("planNext")}</p>
                {canPropose(ctx) ? (
                  <Link
                    href={`${base}/recommendations?${draft.toString()}`}
                    className="text-primary hover:underline"
                  >
                    {t("draftRecommendation")}
                  </Link>
                ) : (
                  <p className="text-muted text-xs">{t("askManager")}</p>
                )}
              </>
            )}
          </div>
        </Card>

        <div className="grid gap-4 md:grid-cols-2" data-testid="hub-steps">
          {steps.map((s) => (
            <Card key={s.roleKey} title={roleName(s.roleKey)}>
              <p className="mb-2">
                <Badge tone={STATUS_TONE[s.status]}>{t(`stepStatus.${s.status}`)}</Badge>
              </p>
              {s.findings.length ? (
                <ul className="space-y-2 text-sm">
                  {s.findings.map((f, i) => {
                    const link = href(f);
                    return (
                      <li key={i}>
                        <Badge tone={f.basis === "RECORD" ? "neutral" : "muted"}>
                          {t(`basis.${f.basis}`)}
                        </Badge>{" "}
                        {link ? (
                          <Link href={link} className="text-primary hover:underline">
                            {label(f)}
                          </Link>
                        ) : (
                          <span className="whitespace-pre-line">{label(f)}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <Link
                href={`${base}/agents/roles/${s.roleKey}`}
                className="text-primary mt-2 inline-block text-xs hover:underline"
              >
                {t("openRole")}
              </Link>
            </Card>
          ))}
        </div>

        <Card title={t("followUpsTitle")}>
          {followUps.length ? (
            <ul className="space-y-1 text-sm" data-testid="hub-followups">
              {followUps.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`${base}/recommendations/${r.id}`}
                    className="text-primary hover:underline"
                  >
                    {r.number} — {r.issue}
                  </Link>
                  <span className="text-muted"> · {trec(`stages.${r.stage}`)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-sm">{t("noFollowUps")}</p>
          )}
        </Card>

        {tried.length ? (
          <Card title={t("triedTitle")}>
            <p className="text-muted mb-2 text-xs">{t("triedHint")}</p>
            <ul className="space-y-2 text-sm" data-testid="hub-tried">
              {tried.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`${base}/recommendations/${r.id}`}
                    className="text-primary hover:underline"
                  >
                    {r.number} — {r.action}
                  </Link>{" "}
                  <Badge tone={r.stage === "EFFECTIVE" ? "success" : "danger"}>
                    {trec(`stages.${r.stage}`)}
                  </Badge>
                  {r.kpiResult || r.effectivenessNote ? (
                    <span className="text-muted block text-xs">
                      {[r.kpiResult, r.effectivenessNote].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </>
  );
}
