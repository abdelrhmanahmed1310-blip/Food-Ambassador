import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import {
  canSeeMeters,
  listMeterReadings,
  meterBranches,
  METER_HISTORY_DAYS,
  METERS,
} from "@/modules/finance/meters";
import { businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { deleteMeterReadingAction, recordMeterReadingAction } from "./actions";

/** Utility meter readings per branch, for use between bills (ADR-268). */
export default async function MeterReadingsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/finance/meters">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeMeters(ctx)) notFound();
  const [t, readings, branches] = await Promise.all([
    getTranslations("meters"),
    listMeterReadings(ctx),
    meterBranches(ctx),
  ]);
  const branch = typeof sp.branch === "string" ? sp.branch : "";
  const shown = branch ? readings.filter((r) => r.branchId === branch) : readings;
  return (
    <>
      <PageHeader title={t("title")} description={t("intro", { days: METER_HISTORY_DAYS })} />
      <div className="space-y-6">
        {branches.length ? (
          <Card title={t("record")}>
            <ActionForm
              action={recordMeterReadingAction.bind(null, orgSlug)}
              submitLabel={t("save")}
              pendingLabel={t("saving")}
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
            >
              <SelectField
                name="branchId"
                label={t("branch")}
                defaultValue={branch || branches[0]!.id}
                options={branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }))}
              />
              <SelectField
                name="meter"
                label={t("meter")}
                defaultValue="ELECTRICITY"
                options={METERS.map((m) => ({ value: m, label: t(`meters.${m}`) }))}
              />
              <TextField
                name="readOn"
                type="date"
                label={t("readOn")}
                defaultValue={businessDate(ctx.timeZone)}
              />
              <TextField name="reading" label={t("reading")} inputMode="decimal" dir="ltr" />
              <TextField name="note" label={t("note")} />
            </ActionForm>
            <p className="text-muted mt-2 text-xs">{t("hint")}</p>
          </Card>
        ) : null}
        <Card title={t("readings")}>
          {shown.length === 0 ? (
            <EmptyState title={t("none")} />
          ) : (
            <Table label={t("readings")}>
              <thead>
                <tr>
                  <Th>{t("readOn")}</Th>
                  <Th>{t("branch")}</Th>
                  <Th>{t("meter")}</Th>
                  <Th>{t("reading")}</Th>
                  <Th>{t("note")}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} data-testid="meter-reading">
                    <Td className="ltr-value whitespace-nowrap">{r.readOn}</Td>
                    <Td className="ltr-value font-mono text-xs">{r.branch}</Td>
                    <Td>{t(`meters.${r.meter}`)}</Td>
                    <Td className="ltr-value tabular-nums">{r.reading}</Td>
                    <Td>{r.note ?? ""}</Td>
                    <Td>
                      {r.canDelete ? (
                        <ConfirmActionButton
                          action={deleteMeterReadingAction.bind(null, orgSlug, r.id)}
                          label={t("delete")}
                          confirmMessage={t("deleteConfirm")}
                          variant="secondary"
                        />
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
