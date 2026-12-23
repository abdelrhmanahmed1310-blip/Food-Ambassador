import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { ScheduleForm, TemplateForm } from "@/components/foodsafety/forms";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { holdsAnyGrant } from "@/modules/access/authorize";
import {
  listSchedules,
  scheduleRoleOptions,
  todaysChecklists,
} from "@/modules/foodsafety/schedules";
import type { DayStatus } from "@/modules/foodsafety/schedule-rules";
import { branchOptions, listRuns, listTemplates } from "@/modules/foodsafety/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createScheduleAction, createTemplateAction, removeScheduleAction } from "../actions";

const STATUS_TONE: Record<DayStatus, "success" | "warning" | "danger" | "neutral"> = {
  DONE: "success",
  DONE_LATE: "warning",
  DUE: "neutral",
  OVERDUE: "danger",
  MISSED: "danger",
};

export default async function ChecklistsPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/checklists">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) notFound();
  const manage = holdsAnyGrant(ctx.grants, "foodsafety.manage");
  const [t, format, templates, runs, today, schedules, roles, branches] = await Promise.all([
    getTranslations(),
    getFormatter(),
    listTemplates(ctx),
    listRuns(ctx),
    todaysChecklists(ctx),
    listSchedules(ctx),
    manage ? scheduleRoleOptions(ctx) : Promise.resolve([]),
    manage ? branchOptions(ctx, "foodsafety.manage") : Promise.resolve([]),
  ]);
  const roleName = new Map(roles.map((r) => [r.key, r.name]));
  const base = `/o/${orgSlug}/food-safety`;
  return (
    <>
      <PageHeader
        title={t("foodSafety.checklistsTitle")}
        description={t("foodSafety.checklistsHint")}
      />
      <div className="space-y-6">
        {/* Today's scheduled checklists, by shift (ADR-303). */}
        <Card title={t("foodSafety.todayTitle")}>
          {today.length === 0 ? (
            <p className="text-muted text-sm">{t("foodSafety.todayNone")}</p>
          ) : (
            <Table label={t("foodSafety.todayTitle")}>
              <thead>
                <tr>
                  <Th>{t("foodSafety.branch")}</Th>
                  <Th>{t("foodSafety.shift")}</Th>
                  <Th>{t("foodSafety.checklist")}</Th>
                  <Th>{t("foodSafety.dueTime")}</Th>
                  <Th>{t("common.status")}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody data-testid="today-checklists">
                {today.map((r) => (
                  <tr key={r.schedule.id} data-status={r.status}>
                    <Td>
                      <span className="ltr-value font-mono text-xs">{r.schedule.branch.code}</span>
                    </Td>
                    <Td>{t(`foodSafety.shifts.${r.schedule.shift}`)}</Td>
                    <Td>
                      {r.schedule.template.name}
                      {r.mine ? (
                        <span className="ms-2">
                          <Badge tone="neutral">{t("foodSafety.forYou")}</Badge>
                        </span>
                      ) : null}
                    </Td>
                    <Td>
                      <span className="ltr-value tabular-nums">{r.schedule.dueTime}</span>
                    </Td>
                    <Td>
                      <Badge tone={STATUS_TONE[r.status]}>
                        {t(`foodSafety.dayStatuses.${r.status}`, { at: r.doneAt ?? "" })}
                      </Badge>
                    </Td>
                    <Td>
                      {r.canRun && (r.status === "DUE" || r.status === "OVERDUE") ? (
                        <Link
                          href={`${base}/checklists/${r.schedule.templateId}?branch=${r.schedule.branchId}`}
                          className="text-primary text-sm hover:underline"
                        >
                          {t("foodSafety.startChecklist")}
                        </Link>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        {templates.length === 0 ? (
          <EmptyState title={t("foodSafety.noTemplates")} />
        ) : (
          <Card>
            <ul className="divide-border divide-y">
              {templates.map((tpl) => (
                <li
                  key={tpl.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <Link
                    href={`${base}/checklists/${tpl.id}`}
                    className="text-primary font-medium hover:underline"
                  >
                    {tpl.name}
                  </Link>
                  <span className="text-muted">
                    {t("foodSafety.itemsRuns", { items: tpl._count.items, runs: tpl._count.runs })}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {manage ? (
          <Card title={t("foodSafety.newTemplate")}>
            <TemplateForm action={createTemplateAction.bind(null, orgSlug)} />
          </Card>
        ) : null}
        <Card title={t("foodSafety.schedulesTitle")}>
          <p className="text-muted mb-3 text-sm">{t("foodSafety.schedulesHint")}</p>
          {schedules.length === 0 ? (
            <p className="text-muted text-sm">{t("foodSafety.noSchedules")}</p>
          ) : (
            <ul className="divide-border mb-4 divide-y" data-testid="schedules">
              {schedules.map((s) => (
                <li
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <span>
                    <span className="ltr-value font-mono text-xs">{s.branch.code}</span> ·{" "}
                    {t(`foodSafety.shifts.${s.shift}`)} · {s.template.name} ·{" "}
                    <span className="ltr-value tabular-nums">{s.dueTime}</span> ·{" "}
                    {s.weekdays.length === 7
                      ? t("foodSafety.everyDay")
                      : s.weekdays.map((d) => t(`foodSafety.weekdayShort.${d}`)).join(" ")}
                    {s.roleKey ? ` · ${roleName.get(s.roleKey) ?? s.roleKey}` : ""}
                  </span>
                  {s.canRemove ? (
                    <ConfirmActionButton
                      action={removeScheduleAction.bind(null, orgSlug, s.id)}
                      label={t("common.remove")}
                      variant="secondary"
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {manage && templates.length > 0 ? (
            <ScheduleForm
              action={createScheduleAction.bind(null, orgSlug)}
              templates={templates.map((tpl) => ({ value: tpl.id, label: tpl.name }))}
              branches={branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }))}
              roles={roles.map((r) => ({ value: r.key, label: r.name }))}
            />
          ) : null}
        </Card>
        {runs.length > 0 ? (
          <Card title={t("foodSafety.recentRuns")}>
            <Table label={t("foodSafety.recentRuns")}>
              <thead>
                <tr>
                  <Th>{t("common.date")}</Th>
                  <Th>{t("foodSafety.checklist")}</Th>
                  <Th>{t("foodSafety.branch")}</Th>
                  <Th>{t("common.status")}</Th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <Td className="whitespace-nowrap">
                      <Link href={`${base}/runs/${r.id}`} className="text-primary hover:underline">
                        {format.dateTime(r.completedAt, {
                          dateStyle: "medium",
                          timeStyle: "short",
                          timeZone: ctx.timeZone,
                        })}
                      </Link>
                    </Td>
                    <Td>{r.template.name}</Td>
                    <Td>
                      <span className="ltr-value font-mono text-xs">{r.branch.code}</span>
                    </Td>
                    <Td>
                      {r.failedCount === 0 ? (
                        <Badge tone="success">{t("foodSafety.allPassed")}</Badge>
                      ) : (
                        <Badge tone="danger">
                          {t("foodSafety.failedCount", { count: r.failedCount })}
                        </Badge>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ) : null}
      </div>
    </>
  );
}
