import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { activityBranches } from "@/modules/agents/activity";
import { canSeeAgents, listRuns } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Every agent run: when, what it found and proposed, how much work it took (ADR-140). */
export default async function AgentRunsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/runs">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  // All runs, organization-wide runs only, or one branch's own runs (ADR-210).
  const branch = typeof sp.branch === "string" ? sp.branch : "";
  const [t, format, runs, branches] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    listRuns(ctx, { branch: branch || undefined }),
    activityBranches(ctx),
  ]);
  const field = "border-border bg-surface rounded-md border px-3 py-2";
  return (
    <>
      <PageHeader
        title={t("runsTitle")}
        description={t("runsIntro")}
        actions={
          <>
            <a
              href={`/o/${orgSlug}/agents/runs/export${branch ? `?branch=${branch}` : ""}`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceCsv")}
            </a>
            <a
              href={`/o/${orgSlug}/agents/runs/export?${branch ? `branch=${branch}&` : ""}format=xlsx`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceXlsx")}
            </a>
          </>
        }
      />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" data-testid="runs-filter">
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t("activityBranch")}</span>
          <select name="branch" defaultValue={branch} className={field}>
            <option value="">{t("activityAll")}</option>
            <option value="ORG">{t("runsOrgWide")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} — {b.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="border-border hover:bg-surface-muted rounded-md border px-3 py-2 text-sm"
        >
          {t("activityApply")}
        </button>
      </form>
      {runs.length === 0 ? (
        <EmptyState title={t("noRuns")} />
      ) : (
        <Table label={t("runsTitle")}>
          <thead>
            <tr>
              <Th>{t("started")}</Th>
              <Th>{t("agent")}</Th>
              <Th>{t("runsFor")}</Th>
              <Th>{t("trigger")}</Th>
              <Th>{t("statusLabel")}</Th>
              <Th>{t("findingsLabel")}</Th>
              <Th>{t("proposalsLabel")}</Th>
              <Th>{t("work")}</Th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} data-testid="agent-run">
                <Td>
                  <Link
                    href={`/o/${orgSlug}/agents/runs/${r.id}`}
                    className="text-primary hover:underline"
                  >
                    {format.dateTime(r.startedAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </Link>
                </Td>
                <Td>{t(`kinds.${r.agent.kind as "REPLENISHMENT"}.name`)}</Td>
                <Td data-testid="run-scope">{r.branch ? r.branch.code : t("runsOrgWide")}</Td>
                <Td>{t(`triggers.${r.trigger}`)}</Td>
                <Td>
                  <Badge
                    tone={
                      r.status === "SUCCEEDED"
                        ? "success"
                        : r.status === "FAILED"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {t(`status.${r.status}`)}
                  </Badge>
                </Td>
                <Td className="tabular-nums">{r.counts.findings}</Td>
                <Td className="tabular-nums">{r.counts.proposals}</Td>
                <Td className="text-muted text-xs">
                  {t("workDetail", { calls: r.toolCalls, ms: r.durationMs ?? 0 })}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
