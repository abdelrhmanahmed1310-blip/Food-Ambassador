import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { activityBranches, agentActivity } from "@/modules/agents/activity";
import { ACTIVITY_TYPES, type ActivityEvent } from "@/modules/agents/activity-rules";
import { AGENT_KINDS } from "@/modules/agents/rules";
import { canSeeAgents, canSeeKind } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

const TONE: Record<ActivityEvent["type"], "success" | "danger" | "warning" | "neutral" | "muted"> =
  {
    RUN: "neutral",
    RUN_FAILED: "danger",
    PROPOSED: "muted",
    SCHEDULED: "warning",
    APPROVED: "success",
    REJECTED: "danger",
    EXPIRED: "muted",
    ACTED: "success",
    STOPPED: "warning",
    SNOOZED: "muted",
    ASSIGNED: "neutral",
    COMMENTED: "neutral",
    SETTINGS_CHANGED: "neutral",
    TRUST_RAISED: "warning",
    TRUST_LOWERED: "neutral",
    ACTIONS_PAUSED: "danger",
    ACTIONS_RESUMED: "success",
  };

/** Everything the agents did and what people did with it, newest first (ADR-188). */
export default async function AgentActivityPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/activity">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  const filter = {
    agent: one(sp.agent),
    branch: one(sp.branch),
    type: one(sp.type),
    from: one(sp.from),
    to: one(sp.to),
  };
  const [t, format, activity, branches] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    agentActivity(ctx, filter),
    activityBranches(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const query = new URLSearchParams(
    Object.entries({
      agent: activity.agent ?? "",
      branch: activity.branchId ?? "",
      type: activity.type ?? "",
      from: activity.from,
      to: activity.to,
    }).filter(([, v]) => v),
  ).toString();
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const field = "border-border bg-surface rounded-md border px-3 py-2";
  const detail = (e: ActivityEvent) => {
    const p = e.params;
    switch (e.type) {
      case "RUN":
        return [
          t("activityRunDetail", {
            findings: Number(p.findings ?? 0),
            critical: Number(p.critical ?? 0),
            proposals: Number(p.proposals ?? 0),
          }),
          // A branch's own run (ADR-208, ADR-210).
          p.branch ? String(p.branch) : "",
        ]
          .filter(Boolean)
          .join(" · ");
      case "RUN_FAILED":
        return String(p.error ?? "");
      case "SCHEDULED":
        return t("activityDue", {
          due: format.dateTime(new Date(String(p.due)), {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: ctx.timeZone,
          }),
        });
      case "ASSIGNED":
        return p.to === "you"
          ? t("activityAssignedYou")
          : p.to
            ? t("activityAssignedTo", { name: String(p.to) })
            : t("activityAssignedNone");
      case "SNOOZED":
        return p.until
          ? t("activitySnoozedUntil", {
              until: format.dateTime(new Date(String(p.until)), {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: ctx.timeZone,
              }),
            })
          : "";
      case "REJECTED":
        return p.reason ? t(`rejectionReasons.${p.reason as "OTHER"}`) : "";
      case "SETTINGS_CHANGED":
        return [
          p.enabled ? t(p.enabled === "on" ? "activityOn" : "activityOff") : "",
          p.autonomy ? t(`autonomyName.${p.autonomy as "SUGGEST"}`) : "",
        ]
          .filter(Boolean)
          .join(" · ");
      case "TRUST_RAISED":
      case "TRUST_LOWERED":
        return p.from && p.to
          ? `${t(`autonomyName.${p.from as "SUGGEST"}`)} → ${t(`autonomyName.${p.to as "SUGGEST"}`)}`
          : "";
      case "COMMENTED":
        return String(p.note ?? "");
      case "ACTIONS_PAUSED":
        return p.returned ? t("activityReturned", { count: Number(p.returned) }) : "";
      default:
        return "";
    }
  };
  return (
    <>
      <PageHeader
        title={t("activityTitle")}
        description={t("activityIntro")}
        actions={
          <>
            <a
              href={`${base}/agents/activity/export?${query}`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceCsv")}
            </a>
            <a
              href={`${base}/agents/activity/export?${query}&format=xlsx`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceXlsx")}
            </a>
          </>
        }
      />
      <div className="space-y-4">
        <form method="get" className="flex flex-wrap items-end gap-3" data-testid="activity-filter">
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("agent")}</span>
            <select name="agent" defaultValue={activity.agent ?? ""} className={field}>
              <option value="">{t("activityAll")}</option>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}.name`)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("activityBranch")}</span>
            <select name="branch" defaultValue={activity.branchId ?? ""} className={field}>
              <option value="">{t("activityAll")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("activityEvent")}</span>
            <select name="type" defaultValue={activity.type ?? ""} className={field}>
              <option value="">{t("activityAll")}</option>
              {ACTIVITY_TYPES.map((k) => (
                <option key={k} value={k}>
                  {t(`activityTypes.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("activityFrom")}</span>
            <input type="date" name="from" defaultValue={activity.from} className={field} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("activityTo")}</span>
            <input type="date" name="to" defaultValue={activity.to} className={field} />
          </label>
          <button
            type="submit"
            className="border-border hover:bg-surface-muted rounded-md border px-3 py-2 text-sm"
          >
            {t("activityApply")}
          </button>
        </form>
        {activity.branchId ? <p className="text-muted text-sm">{t("activityBranchNote")}</p> : null}
        {activity.events.length === 0 ? (
          <EmptyState title={t("activityNone")} />
        ) : (
          <Table label={t("activityTitle")}>
            <thead>
              <tr>
                <Th>{t("activityWhen")}</Th>
                <Th>{t("agent")}</Th>
                <Th>{t("activityEvent")}</Th>
                <Th>{t("activityWhat")}</Th>
                <Th>{t("activityBy")}</Th>
              </tr>
            </thead>
            <tbody>
              {activity.events.map((e) => (
                <tr key={e.key} data-testid="activity-event" data-type={e.type}>
                  <Td className="whitespace-nowrap">
                    {format.dateTime(e.at, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </Td>
                  <Td>{e.kind ? t(`kinds.${e.kind}.name`) : t("activityAllAgents")}</Td>
                  <Td>
                    <Badge tone={TONE[e.type]}>{t(`activityTypes.${e.type}`)}</Badge>
                  </Td>
                  <Td>
                    {e.link ? (
                      <Link href={`${base}/${e.link}`} className="text-primary hover:underline">
                        {e.title || t(`activityTypes.${e.type}`)}
                      </Link>
                    ) : (
                      e.title
                    )}
                    {detail(e) ? <div className="text-muted text-xs">{detail(e)}</div> : null}
                  </Td>
                  <Td>
                    {e.actorUserId
                      ? (activity.people[e.actorUserId] ?? "—")
                      : e.kind
                        ? t("activityTheAgent")
                        : "—"}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {activity.truncated ? <p className="text-muted text-sm">{t("activityTruncated")}</p> : null}
      </div>
    </>
  );
}
