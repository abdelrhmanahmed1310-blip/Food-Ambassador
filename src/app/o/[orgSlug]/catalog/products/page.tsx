import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { ListFilters } from "@/components/ui/list-filters";
import { Pagination } from "@/components/ui/pagination";
import {
  Badge,
  EmptyState,
  LinkButton,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { hasPermission } from "@/modules/access/authorize";
import { listProducts, PRODUCT_GAPS } from "@/modules/catalog/service";
import { ActionForm, SelectField } from "@/components/forms/fields";
import { setProductsCategoryAction } from "../actions";
import { pageSchema } from "@/modules/shared/schemas";
import { listStatusSchema } from "@/modules/sites/schemas";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { categoryName, categoryOptions, productName } from "@/server/inventory-view";
import { listCategories } from "@/modules/catalog/categories";
import { isUuid } from "@/lib/uuid";

export default async function ProductsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/catalog/products">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!hasPermission(ctx.grants, "catalog.view")) notFound();
  const q = typeof sp.q === "string" ? sp.q : undefined;
  const status = listStatusSchema.parse(sp.status);
  const page = pageSchema.parse(sp.page);
  const categoryId =
    typeof sp.categoryId === "string" && isUuid(sp.categoryId) ? sp.categoryId : undefined;
  // Nutrition reference filter (ADR-136).
  const nutrition =
    sp.nutrition === "linked" || sp.nutrition === "unlinked" ? sp.nutrition : undefined;
  // A master data gap (ADR-251), as the master data quality agent reports them.
  const gap = PRODUCT_GAPS.find((g) => g === sp.gap);
  const [t, locale, result, categories] = await Promise.all([
    getTranslations(),
    getLocale(),
    listProducts(ctx, { q, status, categoryId, nutrition, gap, page }),
    listCategories(ctx, { includeArchived: true }),
  ]);
  const canManage = hasPermission(ctx.grants, "catalog.manage");
  // Several products put in one category at once (ADR-251), for those who keep the catalog.
  const bulk = canManage && categories.some((c) => !c.archivedAt);
  const base = `/o/${orgSlug}/catalog/products`;
  const newButton = canManage ? (
    <LinkButton href={`${base}/new`}>{t("catalog.newProduct")}</LinkButton>
  ) : undefined;

  return (
    <>
      <PageHeader
        title={t("catalog.productsTitle")}
        actions={
          <>
            <LinkButton href={`${base}/export`} variant="secondary">
              {t("catalog.exportProducts")}
            </LinkButton>
            <LinkButton href={`${base}/export?format=xlsx`} variant="secondary">
              {t("common.excel")}
            </LinkButton>
            {canManage ? (
              <LinkButton href={`/o/${orgSlug}/catalog/import`} variant="secondary">
                {t("nav.import")}
              </LinkButton>
            ) : null}
            {newButton}
          </>
        }
      />
      <ListFilters
        q={q}
        status={status}
        extra={[
          categories.length > 0
            ? {
                name: "categoryId",
                label: t("catalog.allCategories"),
                value: categoryId,
                options: categoryOptions(categories, locale),
              }
            : undefined,
          {
            name: "gap",
            label: t("catalog.anyGap"),
            value: gap,
            options: PRODUCT_GAPS.map((g) => ({ value: g, label: t(`catalog.gaps.${g}`) })),
          },
          {
            name: "nutrition",
            label: t("productReference.anyReference"),
            value: nutrition,
            options: [
              { value: "linked", label: t("productReference.withReference") },
              { value: "unlinked", label: t("productReference.withoutReference") },
            ],
          },
        ]}
      />
      {result.total === 0 && !q && status === "active" ? (
        <EmptyState
          title={t("catalog.emptyProducts")}
          hint={t("catalog.emptyProductsHint")}
          action={newButton}
        />
      ) : result.items.length === 0 ? (
        <EmptyState title={t("common.noResults")} />
      ) : (
        <ActionForm
          action={setProductsCategoryAction.bind(null, orgSlug)}
          submitLabel={t("catalog.bulkCategorySubmit")}
          pendingLabel={t("common.saving")}
          submitVariant="secondary"
          hideSubmit={!bulk}
          className="space-y-3"
        >
          {bulk ? (
            <div className="flex flex-wrap items-end gap-2" data-testid="bulk-category">
              <SelectField
                name="categoryId"
                label={t("catalog.bulkCategory")}
                placeholder={t("catalog.bulkCategoryPick")}
                options={categoryOptions(
                  categories.filter((c) => !c.archivedAt),
                  locale,
                )}
              />
              <p className="text-muted text-xs">{t("catalog.bulkCategoryHint")}</p>
            </div>
          ) : null}
          <Table label={t("catalog.productsTitle")}>
            <thead>
              <tr>
                {bulk ? <Th>{t("catalog.select")}</Th> : null}
                <Th>{t("catalog.sku")}</Th>
                <Th>{t("branches.name")}</Th>
                <Th>{t("catalog.type")}</Th>
                <Th>{t("catalog.category")}</Th>
                <Th>{t("catalog.baseUnit")}</Th>
                <Th>{t("catalog.lotTracking")}</Th>
                <Th>{t("common.status")}</Th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((p) => (
                <tr key={p.id}>
                  {bulk ? (
                    <Td>
                      <input
                        type="checkbox"
                        name="productIds"
                        value={p.id}
                        aria-label={t("catalog.selectProduct", { sku: p.sku })}
                        disabled={p.archivedAt !== null}
                      />
                    </Td>
                  ) : null}
                  <Td>
                    <span className="ltr-value font-mono text-xs">{p.sku}</span>
                  </Td>
                  <Td>
                    <Link
                      href={`${base}/${p.id}`}
                      className="text-primary font-medium hover:underline"
                    >
                      {productName(p, locale)}
                    </Link>
                  </Td>
                  <Td>{t(`catalog.types.${p.type}`)}</Td>
                  <Td>{p.category ? categoryName(p.category, locale) : "—"}</Td>
                  <Td>
                    <span className="ltr-value font-mono text-xs">{p.baseUom.code}</span>
                  </Td>
                  <Td>{t(`catalog.lotModes.${p.lotTracking}`)}</Td>
                  <Td>
                    {p.archivedAt ? (
                      <Badge tone="muted">{t("common.archived")}</Badge>
                    ) : (
                      <Badge tone="success">{t("common.active")}</Badge>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </ActionForm>
      )}
      <Pagination
        basePath={base}
        params={{
          q,
          categoryId,
          nutrition,
          gap,
          status: status === "active" ? undefined : status,
        }}
        page={result.page}
        pageCount={result.pageCount}
        total={result.total}
      />
    </>
  );
}
