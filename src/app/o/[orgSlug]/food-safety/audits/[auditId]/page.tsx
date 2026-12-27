import Link from "next/link";
import { ReportPdfLink } from "@/components/ui/report-pdf-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  AuditAnswersForm,
  CompleteAuditForm,
  FindingForm,
} from "@/components/foodsafety/quality-forms";
import { ReasonForm } from "@/components/procurement/forms";
import {
  Badge,
  Card,
  DescriptionList,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { getAudit } from "@/modules/foodsafety/quality";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { canManageScars } from "@/modules/foodsafety/scar";
import { ScarRaiseForm } from "@/components/foodsafety/scar-forms";
import { raiseScarAction } from "../../../suppliers/scar-actions";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  addFindingAction,
  cancelAuditAction,
  completeAuditAction,
  saveAuditAnswersAction,
} from "../../quality-actions";

const SEV_TONE = {
  OBSERVATION: "neutral",
  MINOR: "warning",
  MAJOR: "danger",
  CRITICAL: "danger",
} as const;

export default async function AuditPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/audits/[auditId]">) {
  const { orgSlug, auditId } = await params;
  if (!isUuid(auditId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const {
    audit: a,
    counts,
    can,
    template,
    questions,
    answers,
    score,
  } = await notFoundOnAppError(getAudit(ctx, auditId));
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const day = (d: Date | null) =>
    d ? format.dateTime(d, { dateStyle: "medium", timeZone: "UTC" }) : "—";
  return (
    <>
      <PageHeader
        title={`${a.number} — ${t(`audits.types.${a.type}`)}`}
        description={`${a.branch.code} — ${a.branch.name} · ${a.auditor}${a.supplier ? ` · ${t("scar.supplierAudit", { supplier: `${a.supplier.code} — ${a.supplier.name}` })}` : ""}`}
        actions={
          <>
            <ReportPdfLink href={`/o/${orgSlug}/food-safety/audits/${a.id}/pdf`} />
            <Badge
              tone={
                a.status === "COMPLETED" ? "success" : a.status === "PLANNED" ? "warning" : "muted"
              }
            >
              {t(`audits.statuses.${a.status}`)}
            </Badge>
          </>
        }
      />
      <div className="space-y-6">
        <Card>
          <DescriptionList
            items={[
              { label: t("audits.scope"), value: a.scope },
              { label: t("audits.plannedOn"), value: day(a.plannedOn) },
              { label: t("audits.conductedOn"), value: day(a.conductedOn) },
              { label: t("audits.result"), value: a.result ?? "—" },
              { label: t("audits.summary"), value: a.summary ?? "—" },
              ...(a.cancelReason
                ? [{ label: t("audits.cancelReason"), value: a.cancelReason }]
                : []),
              {
                label: t("audits.findings"),
                value: counts
                  .map((c) => `${c.count} ${t(`audits.severities.${c.severity}`)}`)
                  .join(" · "),
              },
            ]}
          />
        </Card>
        {/* Scored against a template (ADR-307). */}
        {template && score ? (
          <Card
            title={t("auditTemplates.scoreTitle", { code: template.code, name: template.name })}
          >
            <div className="space-y-3 text-sm" data-testid="audit-score">
              <p>
                <span className="ltr-value text-2xl font-bold tabular-nums">
                  {score.score === null ? t("auditTemplates.noScore") : `${score.score}%`}
                </span>{" "}
                <span className="text-muted">
                  {t("auditTemplates.passMarkShort", { mark: template.passMark.toString() })}
                </span>{" "}
                {score.knockedOut ? (
                  <Badge tone="danger">{t("auditTemplates.knockedOut")}</Badge>
                ) : score.passed === null ? null : score.passed ? (
                  <Badge tone="success">{t("auditTemplates.pass")}</Badge>
                ) : (
                  <Badge tone="danger">{t("auditTemplates.fail")}</Badge>
                )}
                {a.status === "PLANNED" ? (
                  <span className="text-muted block text-xs">
                    {t("auditTemplates.liveHint", {
                      answered: answers.length,
                      total: questions.length,
                    })}
                  </span>
                ) : null}
              </p>
              {score.sections.length ? (
                <ul className="flex flex-wrap gap-3 text-xs">
                  {score.sections.map((sec) => (
                    <li key={sec.section} className="border-border rounded-md border px-2 py-1">
                      {sec.section}:{" "}
                      <span className="ltr-value">
                        {sec.score === null ? "—" : `${sec.score}%`}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {a.status !== "PLANNED" && answers.length ? (
                <Table label={t("auditTemplates.answersTitle")}>
                  <thead>
                    <tr>
                      <Th>{t("auditTemplates.section")}</Th>
                      <Th>{t("auditTemplates.question")}</Th>
                      <Th>{t("auditTemplates.answer")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {answers.map((x) => (
                      <tr key={x.id}>
                        <Td>{x.section}</Td>
                        <Td>
                          {x.text}
                          {x.note ? (
                            <span className="text-muted block text-xs">{x.note}</span>
                          ) : null}
                        </Td>
                        <Td>{t(`auditTemplates.answers.${x.answer as "YES" | "NO" | "NA"}`)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : null}
            </div>
            {can.edit && questions.length ? (
              <div className="mt-4">
                <AuditAnswersForm
                  action={saveAuditAnswersAction.bind(null, orgSlug, a.id)}
                  questions={questions}
                  given={answers}
                />
                <p className="text-muted mt-2 text-xs">{t("auditTemplates.answerHint")}</p>
              </div>
            ) : null}
          </Card>
        ) : null}
        <Card title={t("audits.findings")}>
          {a.findings.length === 0 ? (
            <EmptyState title={t("audits.noFindings")} />
          ) : (
            <Table label={t("audits.findings")}>
              <thead>
                <tr>
                  <Th>{t("audits.severity")}</Th>
                  <Th>{t("audits.finding")}</Th>
                  <Th>{t("audits.nonConformance")}</Th>
                </tr>
              </thead>
              <tbody>
                {a.findings.map((f) => (
                  <tr key={f.id}>
                    <Td>
                      <Badge tone={SEV_TONE[f.severity]}>
                        {t(`audits.severities.${f.severity}`)}
                      </Badge>
                    </Td>
                    <Td>
                      {f.description}
                      {f.reference ? (
                        <span className="text-muted block text-xs">{f.reference}</span>
                      ) : null}
                    </Td>
                    <Td>
                      {f.nonConformance ? (
                        <Link
                          href={`/o/${orgSlug}/food-safety/non-conformances/${f.nonConformance.id}`}
                          className="ltr-value text-primary font-mono text-xs hover:underline"
                        >
                          {f.nonConformance.number}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {can.edit ? (
            <div className="mt-4">
              <FindingForm action={addFindingAction.bind(null, orgSlug, a.id)} />
            </div>
          ) : null}
        </Card>
        {/* A supplier audit (ADR-308): ask the supplier for corrective action. */}
        {a.supplier && canManageScars(ctx) && a.status !== "CANCELLED" ? (
          <Card title={t("scar.raiseFromAudit", { supplier: a.supplier.code })}>
            <ScarRaiseForm
              action={raiseScarAction.bind(null, orgSlug)}
              suppliers={[]}
              defaults={{ supplierId: a.supplier.id, source: "AUDIT", auditId: a.id }}
              dueDefault={addDays(businessDate(ctx.timeZone), 14)}
            />
          </Card>
        ) : null}
        {can.edit ? (
          <Card title={t("audits.completeTitle")}>
            <CompleteAuditForm
              action={completeAuditAction.bind(null, orgSlug, a.id)}
              today={businessDate(ctx.timeZone)}
            />
            {a.findings.length === 0 ? (
              <div className="mt-6 max-w-md">
                <ReasonForm
                  action={cancelAuditAction.bind(null, orgSlug, a.id)}
                  label={t("audits.cancelReason")}
                  submitLabel={t("audits.cancel")}
                  variant="danger"
                />
              </div>
            ) : null}
          </Card>
        ) : null}
      </div>
    </>
  );
}
