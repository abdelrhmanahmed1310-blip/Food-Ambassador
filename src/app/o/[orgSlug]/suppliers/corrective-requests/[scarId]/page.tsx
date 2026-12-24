import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  ScarNoteForm,
  ScarResponseForm,
  ScarSendBackForm,
} from "@/components/foodsafety/scar-forms";
import { Alert, Badge, Card, DescriptionList, PageHeader } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { getScar } from "@/modules/foodsafety/scar";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  scarCancelAction,
  scarCloseAction,
  scarResponseAction,
  scarSendBackAction,
} from "../../scar-actions";

/** One supplier corrective action request (ADR-308). */
export default async function ScarPage({
  params,
}: PageProps<"/o/[orgSlug]/suppliers/corrective-requests/[scarId]">) {
  const { orgSlug, scarId } = await params;
  if (!isUuid(scarId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const { scar: s, overdue, names, can } = await notFoundOnAppError(getScar(ctx, scarId));
  const [t, format] = await Promise.all([getTranslations("scar"), getFormatter()]);
  const base = `/o/${orgSlug}`;
  const dt = (d: Date | null) =>
    d
      ? format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone })
      : "—";
  return (
    <>
      <PageHeader
        title={`${s.number} — ${s.title}`}
        description={`${s.supplier.code} — ${s.supplier.name}`}
        actions={
          <>
            <Badge
              tone={
                s.status === "CLOSED" ? "success" : s.status === "CANCELLED" ? "muted" : "warning"
              }
            >
              {t(`statuses.${s.status as "OPEN"}`)}
            </Badge>
            {overdue ? <Badge tone="danger">{t("overdue")}</Badge> : null}
          </>
        }
      />
      <div className="space-y-6">
        <Card>
          <DescriptionList
            items={[
              {
                label: t("description"),
                value: <span className="whitespace-pre-line">{s.description}</span>,
              },
              { label: t("source"), value: t(`sources.${s.source as "OTHER"}`) },
              {
                label: t("dueOn"),
                value: format.dateTime(s.responseDueOn, { dateStyle: "medium", timeZone: "UTC" }),
              },
              {
                label: t("requestedBy"),
                value: `${names.requestedBy ?? "—"} · ${dt(s.requestedAt)}`,
              },
              ...(s.nonConformance
                ? [
                    {
                      label: t("nonConformance"),
                      value: (
                        <Link
                          href={`${base}/food-safety/non-conformances/${s.nonConformance.id}`}
                          className="ltr-value text-primary font-mono text-xs hover:underline"
                        >
                          {s.nonConformance.number}
                        </Link>
                      ),
                    },
                  ]
                : []),
              ...(s.audit
                ? [
                    {
                      label: t("audit"),
                      value: (
                        <Link
                          href={`${base}/food-safety/audits/${s.audit.id}`}
                          className="ltr-value text-primary font-mono text-xs hover:underline"
                        >
                          {s.audit.number}
                        </Link>
                      ),
                    },
                  ]
                : []),
              ...(s.cancelReason ? [{ label: t("cancelReason"), value: s.cancelReason }] : []),
            ]}
          />
        </Card>
        <Card title={t("responseTitle")}>
          {s.respondedAt ? (
            <div data-testid="scar-response">
              <DescriptionList
                items={[
                  { label: t("rootCause"), value: s.rootCause },
                  { label: t("correctiveAction"), value: s.correctiveAction },
                  { label: t("preventiveAction"), value: s.preventiveAction ?? "—" },
                  {
                    label: t("recordedBy"),
                    value: `${names.respondedBy ?? "—"} · ${dt(s.respondedAt)}`,
                  },
                ]}
              />
            </div>
          ) : (
            <p className="text-muted text-sm">{t("awaiting")}</p>
          )}
          {can.respond ? (
            <div className="mt-4">
              <p className="text-muted mb-2 text-xs">{t("responseHint")}</p>
              <ScarResponseForm action={scarResponseAction.bind(null, orgSlug, s.id)} />
            </div>
          ) : null}
        </Card>
        {can.review ? (
          <Card title={t("verifyTitle")}>
            {can.close ? (
              <ScarNoteForm
                action={scarCloseAction.bind(null, orgSlug, s.id)}
                label={t("verification")}
                submitLabel={t("close")}
              />
            ) : (
              <Alert tone="info">{t("verifyByOther")}</Alert>
            )}
            <div className="mt-4">
              <ScarSendBackForm
                action={scarSendBackAction.bind(null, orgSlug, s.id)}
                dueDefault={addDays(businessDate(ctx.timeZone), 7)}
              />
            </div>
          </Card>
        ) : null}
        {s.closedAt ? (
          <Card title={t("verifyTitle")}>
            <p className="text-sm">
              {s.closeNote}
              <span className="text-muted block text-xs">
                {names.closedBy ?? "—"} · {dt(s.closedAt)}
              </span>
            </p>
          </Card>
        ) : null}
        {can.cancel ? (
          <div className="max-w-md">
            <ScarNoteForm
              action={scarCancelAction.bind(null, orgSlug, s.id)}
              label={t("cancelReason")}
              submitLabel={t("cancel")}
              variant="danger"
            />
          </div>
        ) : null}
      </div>
    </>
  );
}
