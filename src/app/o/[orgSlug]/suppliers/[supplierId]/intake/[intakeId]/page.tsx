import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { SupplierDocumentForm } from "@/components/procurement/compliance-forms";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { hasPermission } from "@/modules/access/authorize";
import { getIntake } from "@/modules/procurement/intake";
import type { Confidence } from "@/modules/procurement/intake-rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import { confirmIntakeAction, discardIntakeAction } from "../../../actions";

const TONE: Record<Confidence, "success" | "warning" | "danger"> = {
  HIGH: "success",
  MEDIUM: "warning",
  LOW: "danger",
};
const FIELDS = [
  "documentType",
  "title",
  "number",
  "issuer",
  "holderName",
  "issuedOn",
  "expiresOn",
  "scope",
] as const;

/** Review what Claude read from a supplier document before it is saved (ADR-305). */
export default async function IntakePage({
  params,
}: PageProps<"/o/[orgSlug]/suppliers/[supplierId]/intake/[intakeId]">) {
  const { orgSlug, supplierId, intakeId } = await params;
  if (!isUuid(supplierId) || !isUuid(intakeId)) notFound();
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "suppliers.manage")) notFound();
  const intake = await notFoundOnAppError(getIntake(ctx, supplierId, intakeId));
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const base = `/o/${orgSlug}/suppliers/${supplierId}`;
  const r = intake.read;
  const shown = (k: (typeof FIELDS)[number]) => {
    const v = r[k].value;
    if (v === null) return null;
    return k === "documentType" ? t(`suppliers.compliance.documentTypes.${v}`) : String(v);
  };
  return (
    <>
      <PageHeader
        title={t("intake.reviewTitle", { supplier: intake.supplier.name })}
        description={t("intake.reviewHint", {
          file: intake.fileName,
          model: intake.model,
          at: format.dateTime(intake.createdAt, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: ctx.timeZone,
          }),
        })}
      />
      <div className="space-y-6">
        {intake.status !== "READ" ? (
          <Alert tone="info">
            {t(`intake.statuses.${intake.status}`)}{" "}
            <Link href={base} className="text-primary hover:underline">
              {t("intake.back")}
            </Link>
          </Alert>
        ) : null}
        {intake.warnings.length ? (
          <div data-testid="intake-warnings">
            <Alert tone="error">
              <ul className="list-disc ps-5 text-sm">
                {intake.warnings.map((w) => (
                  <li key={w} data-warning={w}>
                    {t(`intake.warnings.${w}`)}
                  </li>
                ))}
              </ul>
            </Alert>
          </div>
        ) : null}
        <Card title={t("intake.readTitle")}>
          <Table label={t("intake.readTitle")}>
            <thead>
              <tr>
                <Th>{t("intake.field")}</Th>
                <Th>{t("intake.value")}</Th>
                <Th>{t("intake.confidence")}</Th>
              </tr>
            </thead>
            <tbody data-testid="intake-fields">
              {FIELDS.map((k) => (
                <tr key={k}>
                  <Td>{t(`intake.fields.${k}`)}</Td>
                  <Td>
                    {shown(k) ?? <span className="text-muted">{t("intake.notOnDocument")}</span>}
                  </Td>
                  <Td>
                    {r[k].value === null ? null : (
                      <Badge tone={TONE[r[k].confidence]}>
                        {t(`intake.confidences.${r[k].confidence}`)}
                      </Badge>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          {r.labTests.length ? (
            <div className="mt-4">
              <h3 className="mb-2 text-sm font-semibold">{t("intake.labTests")}</h3>
              <Table label={t("intake.labTests")}>
                <thead>
                  <tr>
                    <Th>{t("intake.parameter")}</Th>
                    <Th>{t("intake.result")}</Th>
                    <Th>{t("intake.limit")}</Th>
                    <Th>{t("intake.outcome")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {r.labTests.map((x, i) => (
                    <tr key={i}>
                      <Td>{x.parameter}</Td>
                      <Td>
                        {x.result} {x.unit ?? ""}
                      </Td>
                      <Td>{x.limit ?? "—"}</Td>
                      <Td>{x.outcome ?? t("intake.noOutcome")}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <p className="text-muted mt-2 text-xs">{t("intake.labHint")}</p>
            </div>
          ) : null}
        </Card>
        {intake.status === "READ" ? (
          <Card title={t("intake.confirmTitle")}>
            <p className="text-muted mb-3 text-sm">{t("intake.confirmHint")}</p>
            <SupplierDocumentForm
              action={confirmIntakeAction.bind(null, orgSlug, supplierId, intakeId)}
              submitLabel={t("intake.confirm")}
              defaults={intake.defaults}
            />
            <div className="mt-4">
              <ConfirmActionButton
                action={discardIntakeAction.bind(null, orgSlug, supplierId, intakeId)}
                label={t("intake.discard")}
                variant="secondary"
              />
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
