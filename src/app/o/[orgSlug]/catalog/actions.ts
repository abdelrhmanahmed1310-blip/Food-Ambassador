"use server";

import { importFileText } from "@/server/uploads/import-file";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  addBarcode,
  addConversion,
  createProduct,
  createUnit,
  removeBarcode,
  removeConversion,
  setProductArchived,
  updateProduct,
  setProductsCategory,
} from "@/modules/catalog/service";
import { createCategory, setCategoryArchived, updateCategory } from "@/modules/catalog/categories";
import { importCategories } from "@/modules/catalog/category-import";
import { importOpeningBalances, importProducts, type ImportResult } from "@/modules/inventory/csv";
import { importPriceList } from "@/modules/procurement/price-list-import";
import { importRecipes } from "@/modules/recipes/recipe-import";
import { importMenu } from "@/modules/menu/import";
import { importBusinessCustomers } from "@/modules/b2b/import";
import { importEmployees } from "@/modules/hr/import";
import { importGuests } from "@/modules/pos/customer-import";
import { importTemperatureLog, readTemperatureLogPhoto } from "@/modules/foodsafety/log-import";
import { IMPORT_TEMPLATES } from "@/modules/imports/templates";
import { readMenuPhoto } from "@/modules/menu/photo";
import { MAX_ATTACHMENT_BYTES } from "@/modules/attachments/rules";
import { templateWorkbook } from "@/lib/xlsx";
import {
  importEquipment,
  importLocations,
  importStockLevels,
  importSuppliers,
  importWarehouses,
} from "@/modules/imports/setup";
import { formValues } from "@/server/actions/handle";
import { setProductImage } from "@/modules/media/images";
import { addExtraPhoto, removeExtraPhoto } from "@/modules/media/images";
import { photoFrom } from "@/server/actions/photo";
import { tenantMutation } from "@/server/actions/tenant";
import { summarizeRowErrors, translateRowErrors } from "@/server/actions/import-errors";

export async function createProductAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createProduct(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/catalog/products/${id}`);
  return state;
}

export async function updateProductAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await updateProduct(ctx, productId, formValues(formData));
    return { message: t("savedSuccessfully") };
  });
}

/** Several products put in one category (ADR-251). */
export async function setProductsCategoryAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("catalog");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const r = await setProductsCategory(ctx, {
      productIds: formData.getAll("productIds").map(String),
      categoryId: String(formData.get("categoryId") ?? ""),
    });
    return { message: t("bulkCategoryDone", { count: r.updated }) };
  });
}

export async function setProductArchivedAction(
  orgSlug: string,
  productId: string,
  archived: boolean,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    setProductArchived(ctx, productId, archived),
  );
}

export async function addBarcodeAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    addBarcode(ctx, productId, formValues(formData)),
  );
}

export async function removeBarcodeAction(
  orgSlug: string,
  productId: string,
  barcodeId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    removeBarcode(ctx, productId, barcodeId),
  );
}

export async function addConversionAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    addConversion(ctx, productId, formValues(formData)),
  );
}

export async function removeConversionAction(
  orgSlug: string,
  productId: string,
  conversionId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    removeConversion(ctx, productId, conversionId),
  );
}

export async function createUnitAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("catalog");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createUnit(ctx, formValues(formData));
    return { message: t("unitCreated") };
  });
}

const MAX_UPLOAD_BYTES = 900_000;

async function readUpload(formData: FormData): Promise<string | null> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_UPLOAD_BYTES) return null;
  // A CSV, or the template workbook's Data sheet (ADR-272).
  return importFileText(file);
}

async function importAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
  run: (ctx: Parameters<typeof importProducts>[0], text: string) => Promise<ImportResult>,
): Promise<ActionState> {
  const t = await getTranslations();
  const text = await readUpload(formData);
  if (text === null)
    return { ok: false, seq: (previous.seq ?? 0) + 1, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await run(ctx, text);
    if (!result.ok) {
      return {
        ok: false,
        formError: t("import.rejected", { count: result.errors.length }),
        data: {
          errors: JSON.stringify(await translateRowErrors(result.errors)),
          summary: JSON.stringify(await summarizeRowErrors(result.errors)),
          total: String(result.errors.length),
        },
      };
    }
    return {
      message:
        t("import.done", { count: result.imported }) +
        (result.linked ? ` ${t("import.linkedToLibrary", { count: result.linked })}` : ""),
      data: { documents: (result.documents ?? []).join(", ") },
    };
  });
}

export async function importProductsAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importProducts);
}

export async function importOpeningBalancesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importOpeningBalances);
}

/** Supplier price lists (ADR-274): new and updated supplier products. */
export async function importPriceListAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations();
  const text = await readUpload(formData);
  if (text === null)
    return { ok: false, seq: (previous.seq ?? 0) + 1, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await importPriceList(ctx, text);
    if (!result.ok) return rejected(t, result);
    return {
      message: t("import.pricesDone", { created: result.created, updated: result.updated }),
    };
  });
}

/** Recipes with their ingredient lines (ADR-275). */
export async function importRecipesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations();
  const text = await readUpload(formData);
  if (text === null)
    return { ok: false, seq: (previous.seq ?? 0) + 1, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await importRecipes(ctx, text);
    if (!result.ok) return rejected(t, result);
    return {
      message: t("import.recipesDone", {
        recipes: result.recipes,
        lines: result.lines,
        activated: result.activated,
      }),
    };
  });
}

/** Menu items and their prices (ADR-277). */
export async function importMenuAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations();
  const text = await readUpload(formData);
  if (text === null)
    return { ok: false, seq: (previous.seq ?? 0) + 1, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await importMenu(ctx, text);
    if (!result.ok) return rejected(t, result);
    return {
      message: t("import.menuDone", {
        items: result.items,
        prices: result.prices,
        categories: result.categories,
      }),
    };
  });
}

/** Employees (ADR-278). */
export async function importEmployeesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importEmployees);
}

/** Business customers (ADR-279). */
export async function importBusinessCustomersAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importBusinessCustomers);
}

/** Guests for the customer list and loyalty (ADR-279). */
export async function importGuestsAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importGuests);
}

/** Set-up list by upload (ADR-280). */
export async function importSuppliersAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importSuppliers);
}

/** Set-up list by upload (ADR-280). */
export async function importWarehousesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importWarehouses);
}

/** Set-up list by upload (ADR-280). */
export async function importLocationsAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importLocations);
}

/** Set-up list by upload (ADR-280). */
export async function importEquipmentAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importEquipment);
}

/** Set-up list by upload (ADR-280). */
export async function importStockLevelsAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importStockLevels);
}

/** Temperature readings from a file (ADR-281). */
export async function importTemperatureLogAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return importAction(orgSlug, previous, formData, importTemperatureLog);
}

/**
 * A photo read into an upload file (ADR-281, ADR-282): the workbook comes
 * back to the browser to download, check and upload. Nothing is saved.
 */
async function photoToFile(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
  read: (
    ctx: Parameters<typeof importProducts>[0],
    file: { name: string; bytes: Uint8Array },
  ) => Promise<{ csv: string; read: number; matched: number }>,
  template: (typeof IMPORT_TEMPLATES)[keyof typeof IMPORT_TEMPLATES],
  doneKey: "photoLogDone" | "photoMenuDone",
): Promise<ActionState> {
  const t = await getTranslations();
  const seq = (previous.seq ?? 0) + 1;
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, seq, fieldErrors: { file: t("attachments.fileRequired") } };
  if (file.size > MAX_ATTACHMENT_BYTES)
    return { ok: false, seq, fieldErrors: { file: t("attachments.tooLarge") } };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const r = await read(ctx, { name: file.name, bytes });
    const workbook = await templateWorkbook(r.csv, template.directions);
    return {
      message: t(`import.${doneKey}`, { read: r.read, matched: r.matched }),
      data: {
        file: Buffer.from(workbook).toString("base64"),
        fileName: `${template.file.replace(/-template$/, "")}-from-photo.xlsx`,
      },
    };
  });
}

export async function readTemperatureLogPhotoAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return photoToFile(
    orgSlug,
    previous,
    formData,
    (ctx, file) => readTemperatureLogPhoto(ctx, formData.get("branchId"), file),
    IMPORT_TEMPLATES.templog,
    "photoLogDone",
  );
}

export async function readMenuPhotoAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return photoToFile(
    orgSlug,
    previous,
    formData,
    readMenuPhoto,
    IMPORT_TEMPLATES.menu,
    "photoMenuDone",
  );
}

async function rejected(
  t: Awaited<ReturnType<typeof getTranslations>>,
  result: ImportResult,
): Promise<Partial<ActionState>> {
  return {
    ok: false,
    formError: t("import.rejected", { count: result.errors.length }),
    data: {
      errors: JSON.stringify(await translateRowErrors(result.errors)),
      summary: JSON.stringify(await summarizeRowErrors(result.errors)),
      total: String(result.errors.length),
    },
  };
}

/** Bulk upload of categories and subcategories (ADR-134). */
export async function importCategoriesAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations();
  const text = await readUpload(formData);
  if (text === null)
    return { ok: false, seq: (previous.seq ?? 0) + 1, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await importCategories(ctx, text);
    if (!result.ok)
      return {
        ok: false,
        formError: t("import.rejected", { count: result.errors.length }),
        data: {
          errors: JSON.stringify(await translateRowErrors(result.errors)),
          summary: JSON.stringify(await summarizeRowErrors(result.errors)),
          total: String(result.errors.length),
        },
      };
    return {
      message: t("import.categoriesDone", { created: result.created, updated: result.updated }),
    };
  });
}

export async function createCategoryAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createCategory(ctx, formValues(formData));
    return { message: t("savedSuccessfully") };
  });
}

export async function updateCategoryAction(
  orgSlug: string,
  categoryId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await updateCategory(ctx, categoryId, formValues(formData));
    return { message: t("savedSuccessfully") };
  });
}

export async function setCategoryArchivedAction(
  orgSlug: string,
  categoryId: string,
  archived: boolean,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    setCategoryArchived(ctx, categoryId, archived),
  );
}

/** Upload or replace the photo (ADR-133). */
export async function setProductPhotoAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("photos");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setProductImage(ctx, productId, await photoFrom(formData));
    return { message: t("saved") };
  });
}

export async function removeProductPhotoAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("photos");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await setProductImage(ctx, productId, null);
    return { message: t("removed") };
  });
}

/** One more photo after the main one (ADR-133). */
export async function addProductExtraPhotoAction(
  orgSlug: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("photos");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addExtraPhoto(ctx, { productId: productId }, await photoFrom(formData));
    return { message: t("saved") };
  });
}

export async function removeProductExtraPhotoAction(
  orgSlug: string,
  photoId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations("photos");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await removeExtraPhoto(ctx, photoId);
    return { message: t("removed") };
  });
}
