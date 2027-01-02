import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, Card, EmptyState, Table, Td, Th } from "@/components/ui/primitives";
import { platformOperator } from "@/modules/billing/platform";
import { controlCenter } from "@/modules/platform/control-center";
import { SECURITY_KINDS } from "@/modules/platform/security-rules";

/**
 * The Admin Control Center (ADR-328): organizations, usage and AI use, what
 * plans grant, and security events, for the platform operator.
 */
export default async function ControlCenterPage({ searchParams }: PageProps<"/platform/control">) {
  const who = await platformOperator();
  if (!who) redirect("/sign-in?next=/platform/control");
  if (!who.ok) {
    if (who.reason === "NOT_LISTED") notFound();
    redirect("/platform");
  }
  const sp = await searchParams;
  const kind = typeof sp.kind === "string" ? sp.kind : undefined;
  const [t, tp, format, c] = await Promise.all([
    getTranslations("controlCenter"),
    getTranslations("platform"),
    getFormatter(),
    controlCenter(who.operator, { kind }),
  ]);
  const n = (v: number) => format.number(v);
  const when = (d: Date | null) =>
    d ? format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) : "—";
  const metric = (m: string) => tp(`metrics.${m.replace(".", "_") as "agent_runs"}`);
  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-muted text-sm">{t("intro")}</p>
        <p className="text-sm">
          <Link href="/platform" className="text-primary hover:underline">
            {t("toBilling")}
          </Link>{" "}
          ·{" "}
          <Link href="/platform/metrics" className="text-primary hover:underline">
            {t("toMetrics")}
          </Link>
        </p>
      </header>

      <Card title={t("orgsTitle")}>
        <p className="mb-3 text-sm" data-testid="cc-totals">
          {t("totals", {
            organizations: c.totals.organizations,
            active: c.totals.active,
            members: c.totals.members,
            activeThisMonth: c.totals.activeThisMonth,
          })}
        </p>
        {c.organizations.length === 0 ? (
          <EmptyState title={t("noOrgs")} />
        ) : (
          <Table label={t("orgsTitle")}>
            <thead>
              <tr>
                <Th>{t("organization")}</Th>
                <Th>{t("plan")}</Th>
                <Th>{t("members")}</Th>
                <Th>{t("agentsOn")}</Th>
                <Th>{t("agentRuns")}</Th>
                <Th>{t("aiTokens")}</Th>
                <Th>{t("switchedOff")}</Th>
                <Th>{t("lastActivity")}</Th>
              </tr>
            </thead>
            <tbody data-testid="cc-orgs">
              {c.organizations.map((o) => (
                <tr key={o.id}>
                  <Td>
                    {o.name} <span className="text-muted ltr-value text-xs">{o.slug}</span>
                    {o.status !== "ACTIVE" ? (
                      <span className="ms-1">
                        <Badge tone="muted">{o.status}</Badge>
                      </span>
                    ) : null}
                  </Td>
                  <Td>
                    {o.plan ? o.plan.name : <span className="text-muted">{t("noPlan")}</span>}
                  </Td>
                  <Td className="tabular-nums">{n(o.members)}</Td>
                  <Td className="tabular-nums">{n(o.agentsOn)}</Td>
                  <Td className="tabular-nums">{n(o.agentRuns)}</Td>
                  <Td className="tabular-nums">{n(o.aiTokens)}</Td>
                  <Td className="text-xs">
                    {t("switchedOffLine", {
                      modules: o.ownModulesOff,
                      functions: o.ownFunctionsOff,
                      planModules: o.planModulesOut,
                      planAgents: o.planAgentsOut,
                    })}
                  </Td>
                  <Td className="text-xs">{when(o.lastActivity)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title={t("usageTitle")}>
        <p className="text-muted mb-3 text-xs">{t("usageHint")}</p>
        <Table label={t("usageTitle")}>
          <thead>
            <tr>
              <Th>{t("metric")}</Th>
              <Th>{t("thisMonth")}</Th>
              <Th>{t("lastMonth")}</Th>
            </tr>
          </thead>
          <tbody data-testid="cc-usage">
            {c.usage.map((u) => (
              <tr key={u.metric}>
                <Td>{metric(u.metric)}</Td>
                <Td className="tabular-nums">{n(u.thisMonth)}</Td>
                <Td className="tabular-nums">{n(u.lastMonth)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <h3 className="mt-4 mb-2 text-sm font-medium">{t("topAi")}</h3>
        {c.topAi.length ? (
          <ol className="list-decimal space-y-1 ps-5 text-sm">
            {c.topAi.map((o) => (
              <li key={o.id}>
                {o.name}: {t("tokens", { count: o.aiTokens })}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted text-sm">{t("noAi")}</p>
        )}
      </Card>

      <Card title={t("securityTitle")}>
        <p className="text-muted mb-3 text-xs">{t("securityHint")}</p>
        <ul className="mb-4 flex flex-wrap gap-2 text-sm" data-testid="cc-security-week">
          {c.security.week.map((w) => (
            <li key={w.kind}>
              <Link href={`/platform/control?kind=${w.kind}#security`} className="hover:underline">
                <Badge tone={w.alert && w.count > 0 ? "danger" : "neutral"}>
                  {t(`kinds.${w.kind}`)}: {n(w.count)}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
        {c.security.repeatedByEmail.length || c.security.repeatedByIp.length ? (
          <div className="mb-4 text-sm" data-testid="cc-repeated">
            <p className="text-danger font-medium">{t("repeatedTitle")}</p>
            <ul className="space-y-1">
              {[...c.security.repeatedByEmail, ...c.security.repeatedByIp].map(([k, count]) => (
                <li key={k}>
                  <span className="ltr-value">{k}</span>: {t("failures", { count })}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div id="security" className="mb-2 flex flex-wrap gap-3 text-xs">
          <Link href="/platform/control#security" className="text-primary hover:underline">
            {t("allKinds")}
          </Link>
          {SECURITY_KINDS.map((k) => (
            <Link
              key={k}
              href={`/platform/control?kind=${k}#security`}
              className={c.security.kind === k ? "font-semibold" : "text-primary hover:underline"}
            >
              {t(`kinds.${k}`)}
            </Link>
          ))}
        </div>
        {c.security.events.length === 0 ? (
          <p className="text-muted text-sm">{t("noEvents")}</p>
        ) : (
          <Table label={t("securityTitle")}>
            <thead>
              <tr>
                <Th>{t("when")}</Th>
                <Th>{t("event")}</Th>
                <Th>{t("who")}</Th>
                <Th>{t("ip")}</Th>
              </tr>
            </thead>
            <tbody data-testid="cc-events">
              {c.security.events.map((e) => (
                <tr key={e.id}>
                  <Td className="text-xs">{when(e.occurredAt)}</Td>
                  <Td>
                    <Badge tone={e.alert ? "danger" : "neutral"}>{t(`kinds.${e.kind}`)}</Badge>
                  </Td>
                  <Td className="ltr-value text-xs">{e.who ?? "—"}</Td>
                  <Td className="ltr-value text-xs">{e.ip ?? "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <h3 className="mt-6 mb-2 text-sm font-medium">{t("accessChanges")}</h3>
        {c.security.audit.length === 0 ? (
          <p className="text-muted text-sm">{t("noEvents")}</p>
        ) : (
          <ul className="space-y-1 text-xs" data-testid="cc-audit">
            {c.security.audit.map((a) => (
              <li key={a.id}>
                {when(a.occurredAt)} · {a.organization} ·{" "}
                <span className="ltr-value">{a.action}</span> ·{" "}
                <span className="ltr-value">{a.actor ?? "—"}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
}
