import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, CheckboxField, SelectField, TextField } from "@/components/forms/fields";
import { Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { canSeePest, PEST_DAYS, pestOverview } from "@/modules/foodsafety/pest";
import { ACTIVITY_LEVELS, DEVICE_KINDS, PESTS } from "@/modules/foodsafety/programs-rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import {
  archivePestDeviceAction,
  createPestDeviceAction,
  raiseNcFromPestCheckAction,
  recordPestCheckAction,
} from "../programs-actions";

const ACTIVITY_TONE = {
  NONE: "success",
  LOW: "neutral",
  MEDIUM: "warning",
  HIGH: "danger",
} as const;

/** Pest control monitoring (ADR-319). */
export default async function PestPage({ params }: PageProps<"/o/[orgSlug]/food-safety/pest">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeePest(ctx)) notFound();
  const [t, tc, format, o] = await Promise.all([
    getTranslations("pest"),
    getTranslations("common"),
    getFormatter(),
    pestOverview(ctx),
  ]);
  const date = (d: string) =>
    format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const branchOptions = o.branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }));
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("summaryTitle", { days: PEST_DAYS })}>
          <div className="flex flex-wrap gap-3" data-testid="pest-summary">
            {ACTIVITY_LEVELS.map((a) => (
              <div key={a} className="border-border rounded-lg border px-4 py-2 text-sm">
                <Badge tone={ACTIVITY_TONE[a]}>{t(`activity.${a}`)}</Badge>
                <span className="ms-2 font-semibold tabular-nums">{o.activity[a]}</span>
              </div>
            ))}
          </div>
          {o.due.length ? (
            <div className="mt-4" data-testid="pest-due">
              <p className="text-warning text-sm font-medium">
                {t("dueTitle", { count: o.due.length })}
              </p>
              <ul className="text-muted mt-1 list-disc ps-5 text-xs">
                {o.due.slice(0, 20).map((d) => (
                  <li key={d.id}>
                    {d.code}:{" "}
                    {d.overdueDays === null
                      ? t("neverChecked")
                      : t("overdueBy", { days: d.overdueDays })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>

        {o.can.record ? (
          <Card title={t("recordTitle")}>
            <p className="text-muted mb-3 text-xs">{t("recordHint")}</p>
            <ActionForm
              action={recordPestCheckAction.bind(null, orgSlug)}
              submitLabel={t("record")}
              className="grid gap-3 sm:grid-cols-3"
            >
              <SelectField
                name="deviceId"
                label={t("device")}
                placeholder={t("noDevice")}
                options={o.devices.map((d) => ({
                  value: d.id,
                  label: `${d.branch.code} · ${d.code} — ${d.location}`,
                }))}
              />
              <SelectField
                name="branchId"
                label={t("branchForSighting")}
                placeholder={t("chooseBranch")}
                options={branchOptions}
              />
              <TextField
                name="checkedOn"
                type="date"
                label={t("checkedOn")}
                defaultValue={o.today}
              />
              <SelectField
                name="activity"
                label={t("activityLabel")}
                options={ACTIVITY_LEVELS.map((a) => ({ value: a, label: t(`activity.${a}`) }))}
                defaultValue="NONE"
              />
              <SelectField
                name="pest"
                label={t("pestLabel")}
                placeholder={t("noPest")}
                options={PESTS.map((p) => ({ value: p, label: t(`pests.${p}`) }))}
              />
              <TextField name="note" label={t("note")} optionalLabel={tc("optional")} />
              <CheckboxField name="byContractor" label={t("byContractor")} />
            </ActionForm>
          </Card>
        ) : null}

        <Card title={t("checksTitle", { days: PEST_DAYS })}>
          {o.checks.length === 0 ? (
            <p className="text-muted text-sm">{t("noChecks")}</p>
          ) : (
            <Table label={t("checksTitle", { days: PEST_DAYS })}>
              <thead>
                <tr>
                  <Th>{t("checkedOn")}</Th>
                  <Th>{t("where")}</Th>
                  <Th>{t("activityLabel")}</Th>
                  <Th>{t("note")}</Th>
                  <Th>{t("nc")}</Th>
                </tr>
              </thead>
              <tbody data-testid="pest-checks">
                {o.checks.map((c) => (
                  <tr key={c.id}>
                    <Td>{date(c.checkedOn)}</Td>
                    <Td>
                      {c.branch} · {c.device ?? t("sighting")}
                      {c.byContractor ? (
                        <span className="text-muted text-xs"> · {t("contractor")}</span>
                      ) : null}
                    </Td>
                    <Td>
                      <Badge tone={ACTIVITY_TONE[c.activity as "NONE"]}>
                        {t(`activity.${c.activity as "NONE"}`)}
                      </Badge>
                      {c.pest ? (
                        <span className="ms-2 text-xs">{t(`pests.${c.pest as "RODENT"}`)}</span>
                      ) : null}
                    </Td>
                    <Td className="text-xs">{c.note ?? "—"}</Td>
                    <Td>
                      {c.nonConformanceId ? (
                        <Link
                          href={`/o/${orgSlug}/food-safety/non-conformances/${c.nonConformanceId}`}
                          className="text-primary text-xs hover:underline"
                        >
                          {t("openNc")}
                        </Link>
                      ) : c.activity !== "NONE" && o.can.record ? (
                        <ActionForm
                          action={raiseNcFromPestCheckAction.bind(null, orgSlug, c.id)}
                          submitLabel={t("raiseNc")}
                          submitVariant="secondary"
                          className=""
                        >
                          {null}
                        </ActionForm>
                      ) : (
                        "—"
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <Card title={t("devicesTitle")}>
          {o.devices.length === 0 ? (
            <p className="text-muted text-sm">{t("noDevices")}</p>
          ) : (
            <Table label={t("devicesTitle")}>
              <thead>
                <tr>
                  <Th>{t("code")}</Th>
                  <Th>{t("kind")}</Th>
                  <Th>{t("location")}</Th>
                  <Th>{t("every")}</Th>
                  <Th>{t("lastChecked")}</Th>
                  {o.can.manage ? <Th>{""}</Th> : null}
                </tr>
              </thead>
              <tbody data-testid="pest-devices">
                {o.devices.map((d) => (
                  <tr key={d.id}>
                    <Td>
                      {d.branch.code} · {d.code}
                    </Td>
                    <Td>{t(`kinds.${d.kind as "BAIT_STATION"}`)}</Td>
                    <Td>{d.location}</Td>
                    <Td className="tabular-nums">{t("everyDays", { days: d.checkEveryDays })}</Td>
                    <Td>{d.lastCheckedOn ? date(d.lastCheckedOn) : t("neverChecked")}</Td>
                    {o.can.manage ? (
                      <Td>
                        <ActionForm
                          action={archivePestDeviceAction.bind(null, orgSlug, d.id)}
                          submitLabel={t("archive")}
                          submitVariant="secondary"
                          className=""
                        >
                          {null}
                        </ActionForm>
                      </Td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {o.can.manage && o.branches.length ? (
            <div className="mt-4">
              <ActionForm
                action={createPestDeviceAction.bind(null, orgSlug)}
                submitLabel={t("addDevice")}
                className="grid gap-3 sm:grid-cols-5"
              >
                <SelectField name="branchId" label={t("branch")} options={branchOptions} />
                <TextField name="code" label={t("code")} dir="ltr" />
                <SelectField
                  name="kind"
                  label={t("kind")}
                  options={DEVICE_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
                />
                <TextField name="location" label={t("location")} />
                <TextField
                  name="checkEveryDays"
                  label={t("checkEveryDays")}
                  defaultValue="30"
                  inputMode="numeric"
                  dir="ltr"
                />
              </ActionForm>
              <p className="text-muted mt-2 text-xs">{t("everyHint")}</p>
            </div>
          ) : null}
        </Card>
      </div>
    </>
  );
}
