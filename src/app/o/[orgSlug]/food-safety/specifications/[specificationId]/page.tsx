import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import {
  Alert,
  Badge,
  Card,
  DescriptionList,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { SHELF_LIFE_BASES, SPEC_CATEGORIES } from "@/modules/foodsafety/programs-rules";
import { getSpecification } from "@/modules/foodsafety/specifications";
import { AppError } from "@/server/errors";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import {
  addParameterAction,
  approveSpecificationAction,
  newSpecificationVersionAction,
  removeParameterAction,
  updateSpecificationAction,
} from "../../programs-actions";

const TONE = { DRAFT: "muted", APPROVED: "success", SUPERSEDED: "muted" } as const;

/** One version of a product specification (ADR-318). */
export default async function SpecificationPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/specifications/[specificationId]">) {
  const { orgSlug, specificationId } = await params;
  const ctx = await requireTenant(orgSlug);
  const data = await getSpecification(ctx, specificationId).catch((e) => {
    if (e instanceof AppError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) notFound();
    throw e;
  });
  const [t, tc, format] = await Promise.all([
    getTranslations("specs"),
    getTranslations("common"),
    getFormatter(),
  ]);
  const { spec: s, product, parameters, versions, names, can } = data;
  const limits = (p: (typeof parameters)[number]) =>
    [
      p.minValue !== null ? `≥ ${p.minValue.toString()}` : null,
      p.maxValue !== null ? `≤ ${p.maxValue.toString()}` : null,
      p.target,
    ]
      .filter(Boolean)
      .join(" · ");
  const base = `/o/${orgSlug}/food-safety/specifications`;
  return (
    <>
      <PageHeader
        title={`${product.sku} — ${product.nameEn}`}
        description={t("versionLine", { version: s.version })}
      />
      <div className="space-y-6">
        <p className="flex items-center gap-2 text-sm">
          <Badge tone={TONE[s.status as "DRAFT"]}>{t(`statuses.${s.status as "DRAFT"}`)}</Badge>
          <span className="text-muted" data-testid="spec-people">
            {t("writtenBy", { name: names.writtenBy ?? "—" })}
            {s.approvedAt
              ? ` · ${t("approvedBy", { name: names.approvedBy ?? "—", date: format.dateTime(s.approvedAt, { dateStyle: "medium", timeZone: ctx.timeZone }) })}`
              : ""}
          </span>
        </p>
        {s.status === "DRAFT" && !can.approve ? (
          <Alert tone="info">{t("approveByOther")}</Alert>
        ) : null}

        <Card title={t("detailsTitle")}>
          {can.edit ? (
            <ActionForm
              action={updateSpecificationAction.bind(null, orgSlug, s.id)}
              submitLabel={tc("save")}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  name="description"
                  label={t("description")}
                  defaultValue={s.description ?? ""}
                  optionalLabel={tc("optional")}
                />
                <TextField
                  name="allergenStatement"
                  label={t("allergenStatement")}
                  defaultValue={s.allergenStatement ?? ""}
                  optionalLabel={tc("optional")}
                />
                <TextField
                  name="storage"
                  label={t("storage")}
                  defaultValue={s.storage ?? ""}
                  optionalLabel={tc("optional")}
                />
                <TextField
                  name="packaging"
                  label={t("packaging")}
                  defaultValue={s.packaging ?? ""}
                  optionalLabel={tc("optional")}
                />
                <TextField
                  name="shelfLifeDays"
                  label={t("shelfLifeDays")}
                  defaultValue={s.shelfLifeDays?.toString() ?? ""}
                  inputMode="numeric"
                  dir="ltr"
                  optionalLabel={tc("optional")}
                />
                <SelectField
                  name="shelfLifeBasis"
                  label={t("shelfLifeBasis")}
                  placeholder={t("noBasis")}
                  options={SHELF_LIFE_BASES.map((b) => ({ value: b, label: t(`bases.${b}`) }))}
                  defaultValue={s.shelfLifeBasis ?? ""}
                />
                <div className="sm:col-span-2">
                  <TextField
                    name="shelfLifeEvidence"
                    label={t("shelfLifeEvidence")}
                    hint={t("shelfLifeEvidenceHint")}
                    defaultValue={s.shelfLifeEvidence ?? ""}
                    optionalLabel={tc("optional")}
                  />
                </div>
              </div>
            </ActionForm>
          ) : (
            <DescriptionList
              items={[
                { label: t("description"), value: s.description ?? "—" },
                { label: t("allergenStatement"), value: s.allergenStatement ?? "—" },
                { label: t("storage"), value: s.storage ?? "—" },
                { label: t("packaging"), value: s.packaging ?? "—" },
                {
                  label: t("shelfLife"),
                  value: (
                    <span data-testid="spec-shelf-life">
                      {s.shelfLifeDays
                        ? t("shelfLifeLine", {
                            days: s.shelfLifeDays,
                            basis: t(`bases.${s.shelfLifeBasis as "VALIDATED"}`),
                          })
                        : "—"}
                    </span>
                  ),
                },
                { label: t("shelfLifeEvidence"), value: s.shelfLifeEvidence ?? "—" },
              ]}
            />
          )}
          {product.shelfLifeDays && s.shelfLifeDays && product.shelfLifeDays !== s.shelfLifeDays ? (
            <p className="text-warning mt-3 text-xs" data-testid="shelf-life-mismatch">
              {t("shelfLifeMismatch", { catalog: product.shelfLifeDays, spec: s.shelfLifeDays })}
            </p>
          ) : null}
        </Card>

        <Card title={t("parametersTitle")}>
          {parameters.length === 0 ? (
            <p className="text-muted text-sm">{t("noParameters")}</p>
          ) : (
            <Table label={t("parametersTitle")}>
              <thead>
                <tr>
                  <Th>{t("category")}</Th>
                  <Th>{t("parameter")}</Th>
                  <Th>{t("limits")}</Th>
                  <Th>{t("unit")}</Th>
                  <Th>{t("method")}</Th>
                  {can.edit ? <Th>{""}</Th> : null}
                </tr>
              </thead>
              <tbody data-testid="spec-parameters">
                {parameters.map((p) => (
                  <tr key={p.id}>
                    <Td>{t(`categories.${p.category as "MICRO"}`)}</Td>
                    <Td>{p.name}</Td>
                    <Td className="ltr-value tabular-nums">{limits(p)}</Td>
                    <Td>{p.unit ?? "—"}</Td>
                    <Td>{p.method ?? "—"}</Td>
                    {can.edit ? (
                      <Td>
                        <ActionForm
                          action={removeParameterAction.bind(null, orgSlug, s.id, p.id)}
                          submitLabel={t("remove")}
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
          {can.edit ? (
            <div className="mt-4">
              <ActionForm
                action={addParameterAction.bind(null, orgSlug, s.id)}
                submitLabel={t("addParameter")}
                className="grid gap-3 sm:grid-cols-4"
              >
                <SelectField
                  name="category"
                  label={t("category")}
                  options={SPEC_CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))}
                />
                <TextField name="name" label={t("parameter")} />
                <TextField name="unit" label={t("unit")} optionalLabel={tc("optional")} />
                <TextField name="method" label={t("method")} optionalLabel={tc("optional")} />
                <TextField
                  name="minValue"
                  label={t("minValue")}
                  inputMode="decimal"
                  dir="ltr"
                  optionalLabel={tc("optional")}
                />
                <TextField
                  name="maxValue"
                  label={t("maxValue")}
                  inputMode="decimal"
                  dir="ltr"
                  optionalLabel={tc("optional")}
                />
                <div className="sm:col-span-2">
                  <TextField
                    name="target"
                    label={t("target")}
                    hint={t("targetHint")}
                    optionalLabel={tc("optional")}
                  />
                </div>
              </ActionForm>
            </div>
          ) : null}
        </Card>

        {can.approve ? (
          <Card title={t("approveTitle")}>
            <ActionForm
              action={approveSpecificationAction.bind(null, orgSlug, s.id)}
              submitLabel={t("approve")}
            >
              <TextField name="note" label={t("approvalNote")} />
            </ActionForm>
          </Card>
        ) : null}

        <Card title={t("versionsTitle")}>
          <ul className="space-y-1 text-sm" data-testid="spec-versions">
            {versions.map((v) => (
              <li key={v.id}>
                <Link
                  href={`${base}/${v.id}`}
                  className={v.id === s.id ? "font-semibold" : "text-primary hover:underline"}
                >
                  {t("versionLine", { version: v.version })}
                </Link>{" "}
                <Badge tone={TONE[v.status as "DRAFT"]}>
                  {t(`statuses.${v.status as "DRAFT"}`)}
                </Badge>
              </li>
            ))}
          </ul>
          {can.newVersion ? (
            <div className="mt-3">
              <ActionForm
                action={newSpecificationVersionAction.bind(null, orgSlug, s.id)}
                submitLabel={t("newVersion")}
                submitVariant="secondary"
                className=""
              >
                {null}
              </ActionForm>
            </div>
          ) : null}
        </Card>
      </div>
    </>
  );
}
