import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import {
  Badge,
  Card,
  DescriptionList,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { getRecommendation, memberChoices } from "@/modules/recommendations/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { AppError } from "@/server/errors";
import { moneyFormatters } from "@/server/inventory-view";
import {
  addTaskAction,
  cancelRecommendationAction,
  completeRecommendationAction,
  completeTaskAction,
  decideRecommendationAction,
  verifyEffectivenessAction,
} from "../actions";

const RISK_TONE = {
  LOW: "neutral",
  MEDIUM: "warning",
  HIGH: "danger",
  CRITICAL: "danger",
} as const;

/** One recommendation: the brief's 14 fields, its tasks and its effectiveness (ADR-323). */
export default async function RecommendationPage({
  params,
}: PageProps<"/o/[orgSlug]/recommendations/[recommendationId]">) {
  const { orgSlug, recommendationId } = await params;
  const ctx = await requireTenant(orgSlug);
  const data = await getRecommendation(ctx, recommendationId).catch((e) => {
    if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) notFound();
    throw e;
  });
  const [t, ta, tr, format, moneyOf, members] = await Promise.all([
    getTranslations("recommendations"),
    getTranslations("agents"),
    getTranslations("agentRoles"),
    getFormatter(),
    moneyFormatters(),
    memberChoices(ctx),
  ]);
  const { recommendation: r, stage, tasks, names, can } = data;
  const when = (d: Date | null) =>
    d ? format.dateTime(d, { dateStyle: "medium", timeZone: ctx.timeZone }) : "—";
  return (
    <>
      <PageHeader
        title={`${r.number} — ${r.issue}`}
        description={t(`sources.${r.source as "MANUAL"}`)}
      />
      <div className="space-y-6">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={RISK_TONE[r.risk as "LOW"]}>{t(`risks.${r.risk as "LOW"}`)}</Badge>
          <Badge tone="neutral">
            <span data-testid="recommendation-stage">{t(`stages.${stage}`)}</span>
          </Badge>
          <span className="text-muted">
            {t("proposedBy", { name: names.author ?? "—", date: when(r.createdAt) })}
          </span>
        </p>

        <Card title={t("detailsTitle")}>
          <DescriptionList
            items={[
              { label: t("issue"), value: r.issue },
              {
                label: t("evidence"),
                value: (
                  <span>
                    <span className="whitespace-pre-line">{r.evidence}</span>
                    {r.evidenceLinks.map((l) => (
                      <Link
                        key={l.path}
                        href={`/o/${orgSlug}/${l.path}`}
                        className="text-primary ms-2 hover:underline"
                      >
                        {l.label}
                      </Link>
                    ))}
                  </span>
                ),
              },
              { label: t("businessImpact"), value: r.businessImpact },
              { label: t("risk"), value: t(`risks.${r.risk as "LOW"}`) },
              {
                label: t("rootCause"),
                value: r.rootCause
                  ? `${r.rootCause}${r.rootCauseHypothesis ? ` (${t("hypothesis")})` : ""}`
                  : "—",
              },
              { label: t("action"), value: r.action },
              {
                label: t("responsible"),
                value:
                  [
                    names.owner,
                    r.ownerAgent ? ta(`kinds.${r.ownerAgent as "REPLENISHMENT"}.name`) : null,
                    r.ownerRole ? tr(`roles.${r.ownerRole as "FOOD_COST"}.name`) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—",
              },
              { label: t("dueOn"), value: r.dueOn },
              { label: t("resources"), value: r.resources ?? "—" },
              {
                label: t("estimatedBenefit"),
                value:
                  r.estimatedBenefit && r.currency
                    ? `${moneyOf(r.currency).money(r.estimatedBenefit)} (${t("estimate")})`
                    : "—",
              },
              { label: t("successKpi"), value: r.successKpi },
              {
                label: t("approval"),
                value: r.decidedAt
                  ? `${t(`approvals.${r.approvalStatus as "APPROVED"}`)} · ${names.decidedBy ?? "—"} · ${r.decisionNote ?? ""}`
                  : t("approvals.PENDING"),
              },
              {
                label: t("implementation"),
                value: t(`implementations.${r.implementationStatus as "NOT_STARTED"}`),
              },
              {
                label: t("effectiveness"),
                value: r.verifiedAt
                  ? `${t(`effectivenessValues.${r.effectiveness as "EFFECTIVE"}`)} · ${names.verifiedBy ?? "—"} · ${r.effectivenessNote ?? ""}${r.kpiResult ? ` · ${r.kpiResult}` : ""}`
                  : t("effectivenessValues.PENDING"),
              },
            ]}
          />
        </Card>

        {can.decide ? (
          <Card title={t("decideTitle")}>
            <ActionForm
              action={decideRecommendationAction.bind(null, orgSlug, r.id)}
              submitLabel={t("decide")}
              className="grid gap-3 sm:grid-cols-3"
            >
              <SelectField
                name="decision"
                label={t("decision")}
                options={[
                  { value: "APPROVED", label: t("approvals.APPROVED") },
                  { value: "REJECTED", label: t("approvals.REJECTED") },
                ]}
              />
              <div className="sm:col-span-2">
                <TextField name="note" label={t("decisionNote")} />
              </div>
            </ActionForm>
          </Card>
        ) : stage === "AWAITING_APPROVAL" ? (
          <p className="text-muted text-sm">{t("awaitingOther")}</p>
        ) : null}

        <Card title={t("tasksTitle")}>
          {tasks.length === 0 ? (
            <p className="text-muted text-sm">{t("noTasks")}</p>
          ) : (
            <Table label={t("tasksTitle")}>
              <thead>
                <tr>
                  <Th>{t("task")}</Th>
                  <Th>{t("owner")}</Th>
                  <Th>{t("dueOn")}</Th>
                  <Th>{t("status")}</Th>
                </tr>
              </thead>
              <tbody data-testid="recommendation-tasks">
                {tasks.map((task) => (
                  <tr key={task.id}>
                    <Td>{task.title}</Td>
                    <Td>{task.owner ?? "—"}</Td>
                    <Td>{task.dueOn}</Td>
                    <Td>
                      {task.status === "DONE" ? (
                        t("taskDone")
                      ) : can.work || task.mine ? (
                        <ActionForm
                          action={completeTaskAction.bind(null, orgSlug, task.id)}
                          submitLabel={t("markDone")}
                          submitVariant="secondary"
                          className=""
                        >
                          {null}
                        </ActionForm>
                      ) : (
                        t("taskOpen")
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {can.work ? (
            <div className="mt-4 space-y-4">
              <ActionForm
                action={addTaskAction.bind(null, orgSlug, r.id)}
                submitLabel={t("addTask")}
                className="grid gap-3 sm:grid-cols-4"
              >
                <div className="sm:col-span-2">
                  <TextField name="title" label={t("task")} />
                </div>
                <SelectField
                  name="ownerUserId"
                  label={t("owner")}
                  options={members.map((m) => ({ value: m.id, label: m.name }))}
                />
                <TextField name="dueOn" type="date" label={t("dueOn")} defaultValue={r.dueOn} />
              </ActionForm>
              <ActionForm
                action={completeRecommendationAction.bind(null, orgSlug, r.id)}
                submitLabel={t("complete")}
                submitVariant="secondary"
                className=""
              >
                <p className="text-muted text-xs">{t("completeHint")}</p>
              </ActionForm>
            </div>
          ) : null}
        </Card>

        {can.verify ? (
          <Card title={t("verifyTitle")}>
            <p className="text-muted mb-3 text-xs">{t("verifyHint", { kpi: r.successKpi })}</p>
            <ActionForm
              action={verifyEffectivenessAction.bind(null, orgSlug, r.id)}
              submitLabel={t("verify")}
              className="grid gap-3 sm:grid-cols-3"
            >
              <SelectField
                name="effective"
                label={t("effectiveness")}
                options={[
                  { value: "EFFECTIVE", label: t("effectivenessValues.EFFECTIVE") },
                  { value: "NOT_EFFECTIVE", label: t("effectivenessValues.NOT_EFFECTIVE") },
                ]}
              />
              <TextField name="kpiResult" label={t("kpiResult")} />
              <TextField name="note" label={t("effectivenessNote")} />
            </ActionForm>
          </Card>
        ) : null}

        {can.cancel ? (
          <Card title={t("cancelTitle")}>
            <ActionForm
              action={cancelRecommendationAction.bind(null, orgSlug, r.id)}
              submitLabel={t("cancel")}
              submitVariant="secondary"
              className="grid gap-3 sm:grid-cols-3"
            >
              <div className="sm:col-span-3">
                <TextField name="note" label={t("cancelNote")} />
              </div>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
