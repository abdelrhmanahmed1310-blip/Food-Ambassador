import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, CheckboxField, SelectField, TextField } from "@/components/forms/fields";
import { AttachmentsCard } from "@/components/attachments/attachments-card";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { listHubRequests } from "@/modules/agents/hub";
import { getRole } from "@/modules/agents/roles-service";
import { memberChoices } from "@/modules/recommendations/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { AppError } from "@/server/errors";
import { completeTaskAction } from "../../../recommendations/actions";
import { askHubAction } from "../../hub/actions";
import { addRoleNoteAction, archiveRoleNoteAction, saveRoleSettingsAction } from "../actions";

/** One agent role: its agents, areas, approval rules, recommendations and notes (ADR-324). */
export default async function AgentRolePage({
  params,
}: PageProps<"/o/[orgSlug]/agents/roles/[roleKey]">) {
  const { orgSlug, roleKey } = await params;
  const ctx = await requireTenant(orgSlug);
  const role = await getRole(ctx, roleKey).catch((e) => {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const [t, ta, trec, th, format, members, conversation] = await Promise.all([
    getTranslations("agentRoles"),
    getTranslations("agents"),
    getTranslations("recommendations"),
    getTranslations("hub"),
    getFormatter(),
    role.can.manage ? memberChoices(ctx) : Promise.resolve([]),
    listHubRequests(ctx, role.key),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  // The schedule: when its agents run, and what falls due (ADR-326).
  const upcoming = [
    ...role.recommendations.map((r) => ({
      key: `r${r.id}`,
      date: r.dueOn,
      label: `${r.number} — ${r.issue}`,
      href: `/recommendations/${r.id}`,
    })),
    ...role.tasks.map((x) => ({
      key: `t${x.id}`,
      date: x.dueOn,
      label: `${x.title} (${x.recommendation.number})`,
      href: `/recommendations/${x.recommendation.id}`,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const hours = (a: (typeof role.agents)[number]) =>
    [a.runHour, ...a.extraRunHours]
      .filter((h): h is number => h !== null)
      .map((h) => `${String(h).padStart(2, "0")}:00`)
      .join(", ");
  const days = (d: number[]) =>
    d.length === 7 ? t("everyDay") : d.map((x) => t(`weekdays.${x}` as never)).join(", ");
  const base = `/o/${orgSlug}`;
  const when = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeZone: ctx.timeZone });
  const autonomy = (kind: string, level: string) => {
    const key = `autonomy.${kind}.${level}`;
    return ta.has(key as never) ? ta(key as never) : ta(`autonomyName.${level}` as never);
  };
  const stage = (r: (typeof role.recommendations)[number]) =>
    r.approvalStatus === "PENDING"
      ? trec("stages.AWAITING_APPROVAL")
      : r.implementationStatus === "DONE"
        ? trec("stages.AWAITING_VERIFICATION")
        : trec("stages.IN_PROGRESS");
  return (
    <>
      <PageHeader
        title={role.name ?? t(`roles.${role.key}.name`)}
        description={t(`roles.${role.key}.scope`)}
      />
      <div className="space-y-6">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          {role.manager ? (
            <span>{t("managerLine", { name: role.manager })}</span>
          ) : (
            <span className="text-muted">{t("noManager")}</span>
          )}
          {!role.enabled ? <Badge tone="warning">{t("paused")}</Badge> : null}
        </p>
        {role.mandate ? <p className="text-sm whitespace-pre-line">{role.mandate}</p> : null}

        <nav aria-label={t("workspaceNav")} className="flex flex-wrap gap-3 text-sm">
          {["conversation", "tasks", "schedule", "documents", "knowledge"].map((k) => (
            <a key={k} href={`#${k}`} className="text-primary hover:underline">
              {t(`sections.${k}` as never)}
            </a>
          ))}
        </nav>

        <div id="conversation">
          <Card title={t("sections.conversation")}>
            <p className="text-muted mb-3 text-xs">{t("conversationHint")}</p>
            <ActionForm
              action={askHubAction.bind(null, orgSlug)}
              submitLabel={t("askRole")}
              className="space-y-3"
            >
              <input type="hidden" name="role" value={role.key} />
              <TextField name="question" label={th("question")} hint={th("questionHint")} />
            </ActionForm>
            {conversation.length ? (
              <ul className="mt-4 space-y-1 text-sm" data-testid="role-conversation">
                {conversation.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`${base}/agents/hub/${c.id}`}
                      className="text-primary hover:underline"
                    >
                      {c.number} — {c.question ?? th(`topics.${c.topic as "GENERAL"}`)}
                    </Link>
                    <span className="text-muted"> · {when(c.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        </div>

        <Card title={t("agentsTitle")}>
          {role.analysisOnly ? (
            <p className="text-muted text-sm">{t("analysisOnlyHint")}</p>
          ) : (
            <ul className="space-y-3 text-sm" data-testid="role-agents">
              {role.agents.map((a) => (
                <li key={a.kind}>
                  <span className="font-medium">{ta(`kinds.${a.kind}.name`)}</span>{" "}
                  <Badge tone={a.enabled ? "success" : "neutral"}>
                    {a.enabled ? t("agentOn") : t("agentOff")}
                  </Badge>
                  <span className="text-muted block text-xs">
                    {t("approvalRule", { rule: autonomy(a.kind, a.autonomy) })}
                    {a.lastRunAt ? ` · ${t("lastRun", { date: when(a.lastRunAt) })}` : ""}
                  </span>
                  {a.waiting ? (
                    <Link
                      href={`${base}/agents/inbox`}
                      className="text-primary text-xs hover:underline"
                    >
                      {t("waitingLine", { count: a.waiting })}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {role.hiddenAgents ? (
            <p className="text-muted mt-2 text-xs">
              {t("hiddenAgents", { count: role.hiddenAgents })}
            </p>
          ) : null}
          <p className="text-muted mt-3 text-xs">{t("guardrails")}</p>
        </Card>

        <Card title={t("areasTitle")}>
          {role.areas.length ? (
            <ul className="flex flex-wrap gap-3 text-sm" data-testid="role-areas">
              {role.areas.map((a) => (
                <li key={a.key}>
                  <Link href={`${base}/${a.path}`} className="text-primary hover:underline">
                    {t(`areas.${a.key}` as never)}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-sm">{t("noAreas")}</p>
          )}
          {role.hiddenAreas ? (
            <p className="text-muted mt-2 text-xs">
              {t("hiddenAreas", { count: role.hiddenAreas })}
            </p>
          ) : null}
        </Card>

        <Card title={t("recommendationsTitle")}>
          {role.recommendations.length ? (
            <ul className="space-y-1 text-sm" data-testid="role-recommendations">
              {role.recommendations.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`${base}/recommendations/${r.id}`}
                    className="text-primary hover:underline"
                  >
                    {r.number} — {r.issue}
                  </Link>
                  <span className="text-muted">
                    {" "}
                    · {stage(r)} · {trec("dueLine", { date: r.dueOn })}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted text-sm">{t("noRecommendations")}</p>
          )}
        </Card>

        <div id="tasks">
          <Card title={t("sections.tasks")}>
            {role.tasks.length ? (
              <ul className="space-y-2 text-sm" data-testid="role-tasks">
                {role.tasks.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-3">
                    <span>{x.title}</span>
                    <Link
                      href={`${base}/recommendations/${x.recommendation.id}`}
                      className="text-primary text-xs hover:underline"
                    >
                      {x.recommendation.number}
                    </Link>
                    <span className="text-muted text-xs">
                      {x.owner ?? "—"} · {trec("dueLine", { date: x.dueOn })}
                    </span>
                    {x.dueOn < today ? <Badge tone="danger">{trec("overdue")}</Badge> : null}
                    {x.mine ? (
                      <ActionForm
                        action={completeTaskAction.bind(null, orgSlug, x.id)}
                        submitLabel={trec("markDone")}
                        submitVariant="secondary"
                        className=""
                      >
                        {null}
                      </ActionForm>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted text-sm">{t("noTasks")}</p>
            )}
          </Card>
        </div>

        <div id="schedule">
          <Card title={t("sections.schedule")}>
            <div className="space-y-3 text-sm" data-testid="role-schedule">
              {role.agents.length ? (
                <ul className="space-y-1">
                  {role.agents.map((a) => (
                    <li key={a.kind}>
                      <span className="font-medium">{ta(`kinds.${a.kind}.name`)}</span>{" "}
                      <span className="text-muted">
                        {a.enabled
                          ? t("runsAt", { hours: hours(a), days: days(a.runDays) })
                          : t("agentOff")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {upcoming.length ? (
                <ul className="space-y-1">
                  {upcoming.map((u) => (
                    <li key={u.key}>
                      <span className={u.date < today ? "text-danger" : "text-muted"}>
                        {u.date}
                      </span>{" "}
                      <Link href={`${base}${u.href}`} className="text-primary hover:underline">
                        {u.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted">{t("nothingDue")}</p>
              )}
            </div>
          </Card>
        </div>

        <div id="documents">
          <Card title={t("sections.documents")}>
            <p className="text-muted mb-3 text-xs">{t("documentsHint")}</p>
            <AttachmentsCard
              ctx={ctx}
              orgSlug={orgSlug}
              entityType="AGENT_ROLE"
              entityId={role.documentId}
            />
          </Card>
        </div>

        <div id="knowledge">
          <Card title={t("sections.knowledge")}>
            <p className="text-muted mb-3 text-xs">{t("notesHint")}</p>
            {role.notes.length ? (
              <ul className="mb-4 space-y-3 text-sm" data-testid="role-notes">
                {role.notes.map((n) => (
                  <li key={n.id} className="border-border border-b pb-2">
                    <p className="whitespace-pre-line">{n.body}</p>
                    <p className="text-muted flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone="muted">{t("providedByPerson")}</Badge>
                      {t("noteBy", { name: n.author ?? "—", date: when(n.createdAt) })}
                      {n.canArchive ? (
                        <ActionForm
                          action={archiveRoleNoteAction.bind(null, orgSlug, n.id)}
                          submitLabel={t("archiveNote")}
                          submitVariant="secondary"
                          className=""
                        >
                          {null}
                        </ActionForm>
                      ) : null}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}
            <ActionForm
              action={addRoleNoteAction.bind(null, orgSlug, role.key)}
              submitLabel={t("addNote")}
              className="space-y-3"
            >
              <TextField name="body" label={t("note")} />
            </ActionForm>
          </Card>
        </div>

        {role.can.manage ? (
          <Card title={t("settingsTitle")}>
            <ActionForm
              action={saveRoleSettingsAction.bind(null, orgSlug, role.key)}
              submitLabel={t("save")}
              className="grid gap-3 sm:grid-cols-2"
            >
              <TextField
                name="name"
                label={t("customName")}
                hint={t("customNameHint")}
                defaultValue={role.name ?? ""}
              />
              <SelectField
                name="managerUserId"
                label={t("manager")}
                placeholder={t("noManager")}
                options={members.map((m) => ({ value: m.id, label: m.name }))}
                defaultValue={role.managerUserId ?? ""}
              />
              <div className="sm:col-span-2">
                <TextField
                  name="mandate"
                  label={t("mandate")}
                  hint={t("mandateHint")}
                  defaultValue={role.mandate ?? ""}
                />
              </div>
              <div className="sm:col-span-2">
                <CheckboxField name="enabled" label={t("enabled")} defaultChecked={role.enabled} />
              </div>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
