import Link from "next/link";
import { ReportPdfLink } from "@/components/ui/report-pdf-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { NcStatusBadge, PriorityBadge, ResponseBadge } from "@/components/foodsafety/badges";
import {
  CorrectiveActionForm,
  EffectivenessForm,
  RootCauseForm,
  SingleTextForm,
} from "@/components/foodsafety/forms";
import { Alert, Badge, Card, DescriptionList, PageHeader } from "@/components/ui/primitives";
import { ScarRaiseForm } from "@/components/foodsafety/scar-forms";
import { isUuid } from "@/lib/uuid";
import { canManageScars, scarSupplierOptions } from "@/modules/foodsafety/scar";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { raiseScarAction } from "../../../suppliers/scar-actions";
import { getNonConformance } from "@/modules/foodsafety/nonconformances";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  addActionAction,
  approveClosureAction,
  closeNcAction,
  completeActionAction,
  containAction,
  effectivenessAction,
  requestClosureAction,
  returnClosureAction,
  rootCauseAction,
  verifyActionAction,
} from "../../actions";

const CHECKS = [
  "ACTIONS_NOT_VERIFIED",
  "NO_CONTAINMENT",
  "NO_ROOT_CAUSE",
  "NO_PREVENTIVE_ACTION",
  "EFFECTIVENESS_NOT_CONFIRMED",
] as const;

export default async function NonConformancePage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/non-conformances/[ncId]">) {
  const { orgSlug, ncId } = await params;
  if (!isUuid(ncId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const nc = await notFoundOnAppError(getNonConformance(ctx, ncId));
  const [t, format, suppliers] = await Promise.all([
    getTranslations(),
    getFormatter(),
    canManageScars(ctx) ? scarSupplierOptions(ctx) : Promise.resolve([]),
  ]);
  const dt = (d: Date | null) =>
    d
      ? format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone })
      : "—";
  const tone = { OPEN: "neutral", DONE: "warning", VERIFIED: "success" } as const;
  // The analysis as recorded for its method (ADR-302).
  const detail = (nc.rcaDetail ?? {}) as {
    whys?: string[];
    causes?: Record<string, string>;
    notes?: string;
  };
  const whys = detail.whys ?? [];
  const causes = Object.entries(detail.causes ?? {});
  const notes = detail.notes ?? null;
  return (
    <>
      <PageHeader
        title={`${nc.number} — ${nc.title}`}
        description={`${nc.branch.code} — ${nc.branch.name}`}
        actions={
          <>
            <ReportPdfLink href={`/o/${orgSlug}/food-safety/non-conformances/${nc.id}/pdf`} />
            <PriorityBadge severity={nc.severity} />
            <ResponseBadge response={nc.response} />
            <NcStatusBadge status={nc.status} />
          </>
        }
      />
      <div className="space-y-6">
        <Card>
          <DescriptionList
            items={[
              {
                label: t("foodSafety.description"),
                value: <span className="whitespace-pre-line">{nc.description}</span>,
              },
              { label: t("foodSafety.source"), value: t(`foodSafety.sources.${nc.source}`) },
              {
                label: t("foodSafety.raisedBy"),
                value: (
                  <>
                    <bdi>{nc.names.raisedBy ?? "—"}</bdi> · <bdi>{dt(nc.raisedAt)}</bdi>
                  </>
                ),
              },
              // Response targets for its priority (ADR-301).
              ...(nc.status === "CLOSED"
                ? []
                : [
                    {
                      label: t("foodSafety.targets"),
                      value: (
                        <span data-testid="nc-targets">
                          {t("foodSafety.respondBy", { at: dt(nc.response.respondBy) })} ·{" "}
                          {t("foodSafety.resolveBy", { at: dt(nc.response.resolveBy) })}
                          {nc.escalationLevel > 0 ? (
                            <span className="text-muted block text-xs">
                              {t("foodSafety.escalated", { level: nc.escalationLevel })}
                            </span>
                          ) : null}
                        </span>
                      ),
                    },
                  ]),
              { label: t("foodSafety.rootCause"), value: nc.rootCause ?? "—" },
              ...(nc.closedAt
                ? [
                    {
                      label: t("foodSafety.closedBy"),
                      value: (
                        <>
                          <bdi>{nc.names.closedBy ?? "—"}</bdi> · <bdi>{dt(nc.closedAt)}</bdi> —{" "}
                          <bdi>{nc.closeNote}</bdi>
                        </>
                      ),
                    },
                  ]
                : []),
              ...(nc.runs.length > 0
                ? [
                    {
                      label: t("foodSafety.checklist"),
                      value: nc.runs.map((r) => (
                        <Link
                          key={r.id}
                          href={`/o/${orgSlug}/food-safety/runs/${r.id}`}
                          className="text-primary block hover:underline"
                        >
                          {r.template.name} · {dt(r.completedAt)}
                        </Link>
                      )),
                    },
                  ]
                : []),
            ]}
          />
        </Card>

        <Card title={t("foodSafety.containment")}>
          {nc.containment ? (
            <p className="text-sm" data-testid="nc-containment">
              <span className="whitespace-pre-line">{nc.containment}</span>
              <span className="text-muted block text-xs">
                <bdi>{nc.names.containedBy ?? "—"}</bdi> · <bdi>{dt(nc.containedAt)}</bdi>
              </span>
            </p>
          ) : (
            <p className="text-muted text-sm">{t("foodSafety.noContainment")}</p>
          )}
          {nc.can.manage ? (
            <div className="mt-3">
              <SingleTextForm
                action={containAction.bind(null, orgSlug, nc.id)}
                name="containment"
                label={t("foodSafety.containmentLabel")}
                submitLabel={t("common.save")}
              />
            </div>
          ) : null}
        </Card>

        <Card title={t("foodSafety.investigation")}>
          {nc.rcaMethod ? (
            <div className="mb-3 space-y-1 text-sm" data-testid="nc-rca">
              <p className="font-medium">{t(`foodSafety.rcaMethods.${nc.rcaMethod}`)}</p>
              {whys.length ? (
                <ol className="list-decimal space-y-0.5 ps-5">
                  {whys.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ol>
              ) : null}
              {causes.length ? (
                <ul className="space-y-0.5">
                  {causes.map(([c, v]) => (
                    <li key={c}>
                      <span className="text-muted">{t(`foodSafety.fishbone.${c}`)}:</span> {v}
                    </li>
                  ))}
                </ul>
              ) : null}
              {notes ? <p className="whitespace-pre-line">{notes}</p> : null}
            </div>
          ) : null}
          {nc.can.manage ? (
            <RootCauseForm
              action={rootCauseAction.bind(null, orgSlug, nc.id)}
              method={nc.rcaMethod ?? undefined}
            />
          ) : nc.rcaMethod ? null : (
            <p className="text-muted text-sm">{t("foodSafety.noRca")}</p>
          )}
        </Card>

        <Card title={t("foodSafety.correctiveActions")}>
          {nc.actions.length === 0 ? (
            <p className="text-muted text-sm">{t("foodSafety.noActions")}</p>
          ) : (
            <ul className="space-y-4">
              {nc.actions.map((a) => (
                <li
                  key={a.id}
                  className="border-border rounded-lg border p-4"
                  data-testid="corrective-action"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{a.description}</p>
                    <span className="flex gap-2">
                      <Badge tone="muted">{t(`foodSafety.actionKinds.${a.kind}`)}</Badge>
                      <Badge tone={tone[a.status]}>
                        {t(`foodSafety.actionStatuses.${a.status}`)}
                      </Badge>
                      {a.overdue ? <Badge tone="danger">{t("foodSafety.overdue")}</Badge> : null}
                    </span>
                  </div>
                  <p className="text-muted mt-1 text-sm">
                    {t("foodSafety.owner")}: <bdi>{a.owner ?? "—"}</bdi> · {t("foodSafety.dueOn")}:{" "}
                    {a.dueOn?.toISOString().slice(0, 10) ?? "—"}
                  </p>
                  {a.doneAt ? (
                    <p className="mt-1 text-sm">
                      {t("foodSafety.doneBy")}: <bdi>{a.doneBy}</bdi> · <bdi>{dt(a.doneAt)}</bdi> —{" "}
                      <bdi>{a.doneNote}</bdi>
                    </p>
                  ) : null}
                  {a.verifiedAt ? (
                    <p className="mt-1 text-sm">
                      {t("foodSafety.verifiedBy")}: <bdi>{a.verifiedBy}</bdi> ·{" "}
                      <bdi>{dt(a.verifiedAt)}</bdi> — <bdi>{a.verifyNote}</bdi>
                    </p>
                  ) : null}
                  {nc.can.manage && a.status === "OPEN" ? (
                    <div className="mt-3">
                      <SingleTextForm
                        action={completeActionAction.bind(null, orgSlug, nc.id, a.id)}
                        name="note"
                        label={t("foodSafety.whatWasDone")}
                        submitLabel={t("foodSafety.markDone")}
                      />
                    </div>
                  ) : null}
                  {a.canVerify ? (
                    <div className="mt-3">
                      <SingleTextForm
                        action={verifyActionAction.bind(null, orgSlug, nc.id, a.id)}
                        name="note"
                        label={t("foodSafety.verification")}
                        submitLabel={t("foodSafety.verify")}
                        variant="primary"
                      />
                    </div>
                  ) : nc.can.manage && a.status === "DONE" ? (
                    <p className="text-muted mt-3 text-sm">{t("foodSafety.verifyByOther")}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {nc.can.manage ? (
            <div className="mt-4">
              <CorrectiveActionForm
                action={addActionAction.bind(null, orgSlug, nc.id)}
                members={nc.members.map((m) => ({ value: m.id, label: m.name }))}
              />
            </div>
          ) : null}
        </Card>

        <Card title={t("foodSafety.effectiveness")}>
          {nc.effectivenessResult ? (
            <p className="text-sm" data-testid="nc-effectiveness">
              <Badge tone={nc.effectivenessResult === "EFFECTIVE" ? "success" : "danger"}>
                {t(`foodSafety.effectivenessResults.${nc.effectivenessResult}`)}
              </Badge>{" "}
              <bdi>{nc.effectivenessNote}</bdi>
              <span className="text-muted block text-xs">
                <bdi>{nc.names.checkedBy ?? "—"}</bdi> · <bdi>{dt(nc.effectivenessCheckedAt)}</bdi>
              </span>
            </p>
          ) : (
            <p className="text-muted text-sm">{t("foodSafety.effectivenessHint")}</p>
          )}
          {nc.can.checkEffectiveness ? (
            <div className="mt-3">
              <EffectivenessForm action={effectivenessAction.bind(null, orgSlug, nc.id)} />
            </div>
          ) : null}
        </Card>

        {/* A supplier caused it: ask them for corrective action (ADR-308). */}
        {canManageScars(ctx) && suppliers.length ? (
          <Card title={t("scar.raiseFromNc")}>
            <ScarRaiseForm
              action={raiseScarAction.bind(null, orgSlug)}
              suppliers={suppliers.map((x) => ({ value: x.id, label: `${x.code} — ${x.name}` }))}
              defaults={{ source: "NON_CONFORMANCE", nonConformanceId: nc.id }}
              dueDefault={addDays(businessDate(ctx.timeZone), 14)}
            />
          </Card>
        ) : null}
        {nc.status === "CLOSED" ? null : nc.approvalNeeded ? (
          <Card title={t("foodSafety.closureApproval")}>
            <p className="text-muted mb-3 text-sm">{t("foodSafety.closureApprovalHint")}</p>
            <ul className="mb-3 space-y-1 text-sm" data-testid="closure-checklist">
              {CHECKS.map((c) => {
                const missing =
                  nc.blockers.includes(c) ||
                  (c === "ACTIONS_NOT_VERIFIED" && nc.blockers.includes("NO_ACTIONS_VERIFIED"));
                return (
                  <li key={c} data-check={c} data-ok={!missing}>
                    <Badge tone={missing ? "warning" : "success"}>
                      {missing ? t("foodSafety.checkMissing") : t("foodSafety.checkDone")}
                    </Badge>{" "}
                    {t(`foodSafety.closureChecks.${c}`)}
                  </li>
                );
              })}
            </ul>
            {nc.closureRequestedAt ? (
              <Alert tone="info">
                {t("foodSafety.closureRequestedBy", {
                  name: nc.names.requestedBy ?? "—",
                  at: dt(nc.closureRequestedAt),
                })}{" "}
                <bdi>{nc.closureRequestNote}</bdi>
              </Alert>
            ) : null}
            <div className="mt-3 space-y-3">
              {nc.can.requestClosure ? (
                <SingleTextForm
                  action={requestClosureAction.bind(null, orgSlug, nc.id)}
                  name="note"
                  label={t("foodSafety.closeNote")}
                  submitLabel={t("foodSafety.requestClosure")}
                  variant="primary"
                />
              ) : null}
              {nc.can.approveClosure ? (
                <SingleTextForm
                  action={approveClosureAction.bind(null, orgSlug, nc.id)}
                  name="note"
                  label={t("foodSafety.approvalNote")}
                  submitLabel={t("foodSafety.approveClosure")}
                  variant="primary"
                />
              ) : nc.closureRequestedAt && nc.can.manage ? (
                <p className="text-muted text-sm">{t("foodSafety.approveByOther")}</p>
              ) : null}
              {nc.can.returnClosure ? (
                <SingleTextForm
                  action={returnClosureAction.bind(null, orgSlug, nc.id)}
                  name="note"
                  label={t("foodSafety.returnNote")}
                  submitLabel={t("foodSafety.returnClosure")}
                />
              ) : null}
            </div>
          </Card>
        ) : nc.can.close ? (
          <Card title={t("foodSafety.closeNc")}>
            <SingleTextForm
              action={closeNcAction.bind(null, orgSlug, nc.id)}
              name="note"
              label={t("foodSafety.closeNote")}
              submitLabel={t("foodSafety.closeNc")}
              variant="primary"
            />
          </Card>
        ) : nc.can.manage ? (
          <Alert tone="info">{t("foodSafety.closeBlocked")}</Alert>
        ) : null}
      </div>
    </>
  );
}
