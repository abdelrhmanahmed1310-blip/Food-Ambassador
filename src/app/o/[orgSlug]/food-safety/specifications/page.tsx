import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ActionForm, SelectField } from "@/components/forms/fields";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import {
  canSeeSpecifications,
  listSpecifications,
  productsWithoutSpecification,
} from "@/modules/foodsafety/specifications";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createSpecificationAction } from "../programs-actions";

const TONE = { DRAFT: "muted", APPROVED: "success", SUPERSEDED: "muted" } as const;

/** Product specifications (ADR-318). */
export default async function SpecificationsPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/specifications">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeSpecifications(ctx)) notFound();
  const [t, specs, products] = await Promise.all([
    getTranslations("specs"),
    listSpecifications(ctx),
    productsWithoutSpecification(ctx),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("listTitle")}>
          {specs.length === 0 ? (
            <EmptyState title={t("empty")} hint={t("emptyHint")} />
          ) : (
            <Table label={t("listTitle")}>
              <thead>
                <tr>
                  <Th>{t("product")}</Th>
                  <Th>{t("version")}</Th>
                  <Th>{t("status")}</Th>
                  <Th>{t("shelfLife")}</Th>
                  <Th>{t("parameters")}</Th>
                </tr>
              </thead>
              <tbody data-testid="spec-list">
                {specs.map((s) => (
                  <tr key={s.id}>
                    <Td>
                      <Link
                        href={`/o/${orgSlug}/food-safety/specifications/${s.id}`}
                        className="text-primary hover:underline"
                      >
                        {s.product.sku} — {s.product.nameEn}
                      </Link>
                    </Td>
                    <Td className="tabular-nums">{s.version}</Td>
                    <Td>
                      <Badge tone={TONE[s.status as "DRAFT"]}>
                        {t(`statuses.${s.status as "DRAFT"}`)}
                      </Badge>
                    </Td>
                    <Td>
                      {s.shelfLifeDays
                        ? t("shelfLifeLine", {
                            days: s.shelfLifeDays,
                            basis: t(`bases.${s.shelfLifeBasis as "VALIDATED"}`),
                          })
                        : "—"}
                    </Td>
                    <Td className="tabular-nums">{s.parameters}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        {products.length ? (
          <Card title={t("startTitle")}>
            <ActionForm
              action={createSpecificationAction.bind(null, orgSlug)}
              submitLabel={t("start")}
            >
              <SelectField
                name="productId"
                label={t("product")}
                options={products.map((p) => ({ value: p.id, label: `${p.sku} — ${p.nameEn}` }))}
              />
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
