import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ImportForm } from "@/components/inventory/forms";
import { Alert, PageHeader } from "@/components/ui/primitives";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import {
  importBusinessCustomersAction,
  importCategoriesAction,
  importEmployeesAction,
  importGuestsAction,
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
  const canEmployees = holdsAnyGrant(ctx.grants, "hr.manage");
  const canCustomers = hasPermission(ctx.grants, "b2b.manage");
  const canGuests = hasPermission(ctx.grants, "customers.manage");
  if (
    ![
      canProducts,
      canOpening,
      canPrices,
      canRecipes,
      canMenu,
      canEmployees,
      canCustomers,
      canGuests,
    ].some(Boolean)
  )
    notFound();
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
        {canEmployees ? (
          <ImportForm
            action={importEmployeesAction.bind(null, orgSlug)}
            title={t("employeesTitle")}
            hint={t("employeesHint")}
            templateHref={template("employees")}
            id="employees"
          />
        ) : null}
        {canCustomers ? (
          <ImportForm
            action={importBusinessCustomersAction.bind(null, orgSlug)}
            title={t("customersTitle")}
            hint={t("customersHint")}
            templateHref={template("customers")}
            id="customers"
          />
        ) : null}
        {canGuests ? (
          <ImportForm
            action={importGuestsAction.bind(null, orgSlug)}
            title={t("guestsTitle")}
            hint={t("guestsHint")}
            templateHref={template("guests")}
            id="guests"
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
