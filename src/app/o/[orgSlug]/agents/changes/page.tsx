import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { Badge, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { undoAgentChangeAction } from "../actions";
import { hasPermission } from "@/modules/access/authorize";
import { agentChangelog } from "@/modules/agents/changelog";
import { changeLines, showValue } from "@/modules/agents/changelog-rules";
import { AGENT_KINDS, type AgentKindCode } from "@/modules/agents/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";

const DAY_CHOICES = [7, 30, 90] as const;

/** How the agents' setup changed, field by field (ADR-265, from ADR-264). */
export default async function AgentChangesPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/changes">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "org.settings.manage")) notFound();
  const agent =
    typeof sp.agent === "string" && (AGENT_KINDS as readonly string[]).includes(sp.agent)
      ? (sp.agent as AgentKindCode)
      : undefined;
  const days = DAY_CHOICES.find((d) => String(d) === sp.days) ?? 30;
  const [t, format, log] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    agentChangelog(ctx, { days, agent }),
  ]);
  const words = { yes: t("changeYes"), no: t("changeNo") };
  const field = "border-border bg-surface rounded-md border px-3 py-2";
  const action = (a: string) =>
    t.has(`changeActions.${a}` as "changeActions.updated")
      ? t(`changeActions.${a}` as "changeActions.updated")
      : a;
  return (
    <>
      <PageHeader title={t("changesTitle")} description={t("changesIntro")} />
      <div className="space-y-4">
        <form method="get" className="flex flex-wrap items-end gap-3" data-testid="changes-filter">
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("agent")}</span>
            <select name="agent" defaultValue={agent ?? ""} className={field}>
              <option value="">{t("activityAll")}</option>
              {AGENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}.name`)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("changesPeriod")}</span>
            <select name="days" defaultValue={String(days)} className={field}>
              {DAY_CHOICES.map((d) => (
                <option key={d} value={d}>
                  {t("changesDays", { days: d })}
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
        {log.entries.length === 0 ? (
          <EmptyState title={t("changesNone")} />
        ) : (
          <Table label={t("changesTitle")}>
            <thead>
              <tr>
                <Th>{t("activityWhen")}</Th>
                <Th>{t("agent")}</Th>
                <Th>{t("changesWhat")}</Th>
                <Th>{t("changesDetail")}</Th>
                <Th>{t("activityBy")}</Th>
              </tr>
            </thead>
            <tbody>
              {log.entries.map((e) => (
                <tr key={e.id} data-testid="change" data-action={e.action}>
                  <Td className="whitespace-nowrap">
                    {format.dateTime(e.at, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </Td>
                  <Td>{e.agent ? t(`kinds.${e.agent}.name`) : t("changesOrganization")}</Td>
                  <Td>
                    {action(e.action)}
                    {e.undid ? (
                      <>
                        {" "}
                        <Badge tone="muted">{t("changeWasUndo")}</Badge>
                      </>
                    ) : null}
                    {e.undoable ? (
                      <div className="mt-1">
                        <ConfirmActionButton
                          action={undoAgentChangeAction.bind(null, orgSlug, e.id)}
                          label={t("changeUndo")}
                          confirmMessage={t("changeUndoConfirm")}
                          variant="secondary"
                        />
                      </div>
                    ) : null}
                  </Td>
                  <Td>
                    <ul className="space-y-0.5 text-xs">
                      {changeLines(e.changes).map((l) => (
                        <li key={l.field}>
                          <code className="ltr-value">{l.field}</code>:{" "}
                          {"value" in l ? (
                            <span className="ltr-value">{showValue(l.value, words)}</span>
                          ) : (
                            <>
                              <span className="ltr-value">{showValue(l.from, words)}</span> →{" "}
                              <span className="ltr-value">{showValue(l.to, words)}</span>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </Td>
                  <Td>
                    {e.by ?? t("changesByJob")}
                    {e.via ? <span className="text-muted text-xs"> · {e.via}</span> : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </>
  );
}
