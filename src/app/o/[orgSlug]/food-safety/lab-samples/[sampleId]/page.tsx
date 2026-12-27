import Link from "next/link";
import { ReportPdfLink } from "@/components/ui/report-pdf-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { LabNutritionForm, LabResultsForm, LabSentForm } from "@/components/foodsafety/lab-forms";
import { SingleTextForm } from "@/components/foodsafety/forms";
import {
  Badge,
  Card,
  DescriptionList,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { hasPermission } from "@/modules/access/authorize";
import { getSample } from "@/modules/foodsafety/lab";
import { businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  cancelSampleAction,
  labNutritionAction,
  sampleResultsAction,
  sampleSentAction,
} from "../../lab-actions";

const OUTCOME_TONE = { PASS: "success", FAIL: "danger", NOT_STATED: "muted" } as const;

/** One laboratory sample and its results (ADR-309). */
export default async function LabSamplePage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/lab-samples/[sampleId]">) {
  const { orgSlug, sampleId } = await params;
  if (!isUuid(sampleId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const { sample: s, overdue, can } = await notFoundOnAppError(getSample(ctx, sampleId));
  const [t, tn, format] = await Promise.all([
    getTranslations("lab"),
    getTranslations("nutrition.nutrients"),
    getFormatter(),
  ]);
  const day = (d: Date | null) =>
    d ? format.dateTime(d, { dateStyle: "medium", timeZone: "UTC" }) : "—";
  const today = businessDate(ctx.timeZone);
  return (
    <>
      <PageHeader
        title={`${s.number} — ${t(`types.${s.sampleType as "OTHER"}`)}`}
        description={`${s.branch.code} — ${s.branch.name} · ${s.laboratory}`}
        actions={
          <>
            <ReportPdfLink href={`/o/${orgSlug}/food-safety/lab-samples/${s.id}/pdf`} />
            <Badge
              tone={
                s.status === "RESULTED" ? "success" : s.status === "CANCELLED" ? "muted" : "warning"
              }
            >
              {t(`statuses.${s.status as "PLANNED"}`)}
            </Badge>
            {overdue ? <Badge tone="danger">{t("overdue")}</Badge> : null}
          </>
        }
      />
      <div className="space-y-6">
        <Card>
          <DescriptionList
            items={[
              { label: t("description"), value: s.description },
              ...(s.product
                ? [{ label: t("product"), value: `${s.product.sku} — ${s.product.nameEn}` }]
                : []),
              ...(s.lotCode ? [{ label: t("lotCode"), value: s.lotCode }] : []),
              { label: t("plannedOn"), value: day(s.plannedOn) },
              { label: t("sentOn"), value: day(s.sentOn) },
              { label: t("labReference"), value: s.labReference ?? "—" },
              ...(s.nonConformance
                ? [
                    {
                      label: t("nonConformance"),
                      value: (
                        <Link
                          href={`/o/${orgSlug}/food-safety/non-conformances/${s.nonConformance.id}`}
                          className="ltr-value text-primary font-mono text-xs hover:underline"
                        >
                          {s.nonConformance.number}
                        </Link>
                      ),
                    },
                  ]
                : []),
              ...(s.cancelReason ? [{ label: t("cancelReason"), value: s.cancelReason }] : []),
            ]}
          />
        </Card>
        {s.results.length ? (
          <Card title={t("resultsTitle")}>
            <Table label={t("resultsTitle")}>
              <thead>
                <tr>
                  <Th>{t("parameter")}</Th>
                  <Th>{t("resultText")}</Th>
                  <Th>{t("limit")}</Th>
                  <Th>{t("outcome")}</Th>
                </tr>
              </thead>
              <tbody data-testid="lab-results">
                {s.results.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      {r.parameter}
                      {r.nutrient ? (
                        <span className="text-muted block text-xs">{tn(r.nutrient as "salt")}</span>
                      ) : null}
                    </Td>
                    <Td>
                      <span dir="auto">
                        {r.resultText} {r.unit ?? ""}
                      </span>
                    </Td>
                    <Td>
                      <span className="ltr-value">
                        {r.specMin || r.specMax
                          ? `${r.specMin?.toString() ?? ""} – ${r.specMax?.toString() ?? ""}`
                          : "—"}
                      </span>
                    </Td>
                    <Td>
                      <Badge tone={OUTCOME_TONE[r.outcome as keyof typeof OUTCOME_TONE]}>
                        {t(`outcomes.${r.outcome as "PASS"}`)}
                      </Badge>
                      <span className="text-muted block text-xs">
                        {t(`sources.${r.outcomeSource as "LAB"}`)}
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ) : null}
        {s.status === "RESULTED" &&
        s.productId &&
        s.results.some((r) => r.nutrient) &&
        hasPermission(ctx.grants, "nutrition.manage") ? (
          <Card title={t("nutritionTitle")}>
            <p className="text-muted mb-3 text-sm">{t("nutritionHint")}</p>
            <LabNutritionForm action={labNutritionAction.bind(null, orgSlug, s.id)} />
          </Card>
        ) : null}
        {can.send ? (
          <Card title={t("sendTitle")}>
            <LabSentForm action={sampleSentAction.bind(null, orgSlug, s.id)} today={today} />
          </Card>
        ) : null}
        {can.result ? (
          <Card title={t("resultsTitle")}>
            <p className="text-muted mb-3 text-sm">{t("resultsHint")}</p>
            <LabResultsForm action={sampleResultsAction.bind(null, orgSlug, s.id)} />
          </Card>
        ) : null}
        {can.cancel ? (
          <div className="max-w-md">
            <SingleTextForm
              action={cancelSampleAction.bind(null, orgSlug, s.id)}
              name="note"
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
