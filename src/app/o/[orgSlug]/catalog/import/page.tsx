import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ImportForm } from "@/components/inventory/forms";
import { Alert, PageHeader } from "@/components/ui/primitives";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import {
  importCategoriesAction,
  importMenuAction,
  importOpeningBalancesAction,
  importPriceListAction,
  importProductsAction,
  importRecipesAction,
} from "../actions";

export default async function ImportPage({ params }: PageProps<"/o/[orgSlug]/catalog/import">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  const canProducts = hasPermission(ctx.grants, "catalog.manage");
  const canOpening = holdsAnyGrant(ctx.grants, "inventory.adjust");
  const canPrices =
    hasPermission(ctx.grants, "suppliers.manage") && hasPermission(ctx.grants, "catalog.view");
  const canRecipes = hasPermission(ctx.grants, "recipes.manage");
  const canMenu = hasPermission(ctx.grants, "menu.manage");
  if (!canProducts && !canOpening && !canPrices && !canRecipes && !canMenu) notFound();
  const t = await getTranslations("import");
  const template = (kind: string) => `/o/${orgSlug}/catalog/import/template?kind=${kind}`;
  return (
    <>
      <PageHeader title={t("title")} />
      <div className="space-y-6">
        <Alert tone="info">{t("allOrNothing")}</Alert>
        {canProducts ? (
          <ImportForm
            action={importCategoriesAction.bind(null, orgSlug)}
            title={t("categoriesTitle")}
            hint={t("categoriesHint")}
            templateHref={template("categories")}
          />
        ) : null}
        {canProducts ? (
          <ImportForm
            action={importProductsAction.bind(null, orgSlug)}
            title={t("productsTitle")}
            hint={t("productsHint")}
            templateHref={template("products")}
          />
        ) : null}
        {canPrices ? (
          <ImportForm
            action={importPriceListAction.bind(null, orgSlug)}
            title={t("pricesTitle")}
            hint={t("pricesHint")}
            templateHref={template("prices")}
            id="prices"
          />
        ) : null}
        {canRecipes ? (
          <ImportForm
            action={importRecipesAction.bind(null, orgSlug)}
            title={t("recipesTitle")}
            hint={t("recipesHint")}
            templateHref={template("recipes")}
            id="recipes"
          />
        ) : null}
        {canMenu ? (
          <ImportForm
            action={importMenuAction.bind(null, orgSlug)}
            title={t("menuTitle")}
            hint={t("menuHint")}
            templateHref={template("menu")}
            id="menu"
          />
        ) : null}
        {canOpening ? (
          <ImportForm
            action={importOpeningBalancesAction.bind(null, orgSlug)}
            title={t("openingTitle")}
            hint={t("openingHint")}
            templateHref={template("opening")}
          />
        ) : null}
      </div>
    </>
  );
}
