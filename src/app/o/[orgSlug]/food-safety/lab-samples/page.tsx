import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { LabSampleForm } from "@/components/foodsafety/lab-forms";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { holdsAnyGrant } from "@/modules/access/authorize";
import { listProductOptions } from "@/modules/catalog/service";
import { listSamples } from "@/modules/foodsafety/lab";
import { branchOptions } from "@/modules/foodsafety/service";
import { businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { planSampleAction } from "../lab-actions";

const TONE = {
  PLANNED: "warning",
  SENT: "neutral",
  RESULTED: "success",
  CANCELLED: "muted",
} as const;

/** Laboratory samples and results (ADR-309). */
export default async function LabSamplesPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/food-safety/lab-samples">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) notFound();
  const canRecord = holdsAnyGrant(ctx.grants, "foodsafety.record");
  const all = sp.all === "1";
  const [t, tc, format, rows, branches, products] = await Promise.all([
    getTranslations("lab"),
    getTranslations("common"),
    getFormatter(),
    listSamples(ctx, { open: !all }),
    canRecord ? branchOptions(ctx, "foodsafety.record") : Promise.resolve([]),
    canRecord && holdsAnyGrant(ctx.grants, "catalog.view")
      ? listProductOptions(ctx)
      : Promise.resolve([]),
  ]);
  const base = `/o/${orgSlug}/food-safety/lab-samples`;
  return (
    <>
      <PageHeader title={t("title")} description={t("hint")} />
      <div className="space-y-6">
        <nav className="flex gap-3 text-sm">
          <Link href={base} className={!all ? "font-semibold" : "text-primary hover:underline"}>
            {t("openOnly")}
          </Link>
          <Link
            href={`${base}?all=1`}
            className={all ? "font-semibold" : "text-primary hover:underline"}
          >
            {tc("all")}
          </Link>
        </nav>
        {rows.length === 0 ? (
          <EmptyState title={t("empty")} />
        ) : (
          <Table label={t("title")}>
            <thead>
              <tr>
                <Th>{t("number")}</Th>
                <Th>{t("branch")}</Th>
                <Th>{t("sampleType")}</Th>
                <Th>{t("plannedOn")}</Th>
                <Th>{t("status")}</Th>
              </tr>
            </thead>
            <tbody data-testid="lab-samples">
              {rows.map((s) => (
                <tr key={s.id}>
                  <Td>
                    <Link
                      href={`${base}/${s.id}`}
                      className="ltr-value text-primary font-mono text-xs hover:underline"
                    >
                      {s.number}
                    </Link>
                    <span className="text-muted block text-xs">{s.description}</span>
                  </Td>
                  <Td>
                    <span className="ltr-value font-mono text-xs">{s.branch.code}</span>
                  </Td>
                  <Td>{t(`types.${s.sampleType as "OTHER"}`)}</Td>
                  <Td className={s.overdue ? "text-danger whitespace-nowrap" : "whitespace-nowrap"}>
                    {format.dateTime(s.plannedOn, { dateStyle: "medium", timeZone: "UTC" })}
                  </Td>
                  <Td>
                    <Badge tone={TONE[s.status as keyof typeof TONE]}>
                      {t(`statuses.${s.status as "PLANNED"}`)}
                    </Badge>
                    {s.failed ? (
                      <span className="ms-1">
                        <Badge tone="danger">{t("outOfSpec", { count: s.failed })}</Badge>
                      </span>
                    ) : null}
                    {s.overdue ? (
                      <span className="ms-1">
                        <Badge tone="danger">{t("overdue")}</Badge>
                      </span>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {canRecord && branches.length ? (
          <Card title={t("planTitle")}>
            <LabSampleForm
              action={planSampleAction.bind(null, orgSlug)}
              branches={branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }))}
              products={products.map((p) => ({ value: p.id, label: `${p.sku} — ${p.nameEn}` }))}
              today={businessDate(ctx.timeZone)}
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}
