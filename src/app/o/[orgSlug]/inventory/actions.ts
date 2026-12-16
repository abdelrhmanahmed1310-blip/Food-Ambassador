"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import { MAX_ATTACHMENT_BYTES } from "@/modules/attachments/rules";
import { importCountSheet, readCountPhoto } from "@/modules/inventory/count-import";
import { summarizeRowErrors, translateRowErrors } from "@/server/actions/import-errors";
import { importFileText } from "@/server/uploads/import-file";
import {
  addCountLine,
  cancelCount,
  createCount,
  postCount,
  rejectCount,
  recordCountedQuantity,
  submitCount,
} from "@/modules/inventory/counts";
import {
  postAdjustment,
  postOpeningBalance,
  postStatusChange,
  postTransfer,
  postWriteOff,
  reverseDocument,
  revalueStock,
} from "@/modules/inventory/operations";
import {
  addShipmentLine,
  cancelShipment,
  createShipment,
  dispatchShipment,
  receiveShipment,
  removeShipmentLine,
} from "@/modules/inventory/shipments";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

/** Posting forms redirect to the new document, which shows exactly what was posted. */
async function postAndShow(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
  post: (
    ctx: Parameters<typeof postOpeningBalance>[0],
    input: Record<string, string>,
  ) => Promise<{ documentId: string }>,
): Promise<ActionState> {
  let documentId = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    documentId = (await post(ctx, formValues(formData))).documentId;
  });
  if (state.ok) redirect(`/o/${orgSlug}/inventory/documents/${documentId}`);
  return state;
}

/** The form's combined "warehouseId:locationId" picker value, split into the service's fields. */
function withPlace(input: Record<string, string>): Record<string, string> {
  const [warehouseId = "", locationId = ""] = (input.place ?? "").split(":");
  return { ...input, warehouseId, locationId };
}

export async function openingBalanceAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return postAndShow(orgSlug, previous, formData, (ctx, input) =>
    postOpeningBalance(ctx, withPlace(input)),
  );
}

export async function adjustmentAction(orgSlug: string, previous: ActionState, formData: FormData) {
  return postAndShow(orgSlug, previous, formData, (ctx, input) =>
    postAdjustment(ctx, withPlace(input)),
  );
}

export async function writeOffAction(orgSlug: string, previous: ActionState, formData: FormData) {
  return postAndShow(orgSlug, previous, formData, postWriteOff);
}

export async function transferAction(orgSlug: string, previous: ActionState, formData: FormData) {
  return postAndShow(orgSlug, previous, formData, (ctx, input) => {
    const [toWarehouseId = "", toLocationId = ""] = (input.destination ?? "").split(":");
    return postTransfer(ctx, { ...input, toWarehouseId, toLocationId });
  });
}

export async function statusChangeAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  return postAndShow(orgSlug, previous, formData, postStatusChange);
}

export async function reverseDocumentAction(
  orgSlug: string,
  documentId: string,
  previous: ActionState,
  formData: FormData,
) {
  let reversalId = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    reversalId = (await reverseDocument(ctx, documentId, formValues(formData))).documentId;
  });
  if (state.ok) redirect(`/o/${orgSlug}/inventory/documents/${reversalId}`);
  return state;
}

// ─── Counts ───

export async function createCountAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createCount(ctx, withPlace(formValues(formData)))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/inventory/counts/${id}`);
  return state;
}

/** Saves every count field that has a value (`line:<id>` inputs). */
/** A filled count sheet, as the workbook or CSV (ADR-276). */
export async function importCountSheetAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const t = await getTranslations();
  const seq = (previous.seq ?? 0) + 1;
  const file = formData.get("file");
  const text =
    file instanceof File && file.size > 0 && file.size <= 900 * 1024
      ? await importFileText(file)
      : null;
  if (text === null) return { ok: false, seq, formError: t("import.fileRequired") };
  return tenantMutation(orgSlug, previous, formData, async (ctx): Promise<Partial<ActionState>> => {
    const result = await importCountSheet(ctx, countId, text);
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
      message: t("countFill.sheetDone", { counted: result.counted, added: result.added }),
    };
  });
}

/** A photo of a filled count sheet, read by Claude (ADR-276). */
export async function readCountPhotoAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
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
    const r = await readCountPhoto(ctx, countId, { name: file.name, bytes });
    const translate = await translateRowErrors(
      r.notMatched.map((m, i) => ({ row: i + 1, column: "", message: m.reason, value: m.text })),
    );
    return {
      message: t("countFill.photoDone", { read: r.read, counted: r.counted, added: r.added }),
      data: {
        notMatched: JSON.stringify(
          r.notMatched.map((m, i) => ({ ...m, reason: translate[i].message })),
        ),
      },
    };
  });
}

export async function recordCountsAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  const t = await getTranslations("common");
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("line:") || typeof value !== "string" || value.trim() === "") continue;
      try {
        await recordCountedQuantity(ctx, countId, key.slice(5), { countedQuantity: value });
      } catch (error) {
        // Point the field error at the input that failed.
        if (error instanceof Error && "details" in error) {
          const details = (
            error as { details?: { issues?: Array<{ path: string; message: string }> } }
          ).details;
          details?.issues?.forEach((i) => (i.path = key));
        }
        throw error;
      }
    }
    return { message: t("savedSuccessfully") };
  });
}

export async function addCountLineAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    addCountLine(ctx, countId, formValues(formData)).then(() => undefined),
  );
}

export async function submitCountAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => submitCount(ctx, countId));
}

export async function postCountAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    postCount(ctx, countId).then(() => undefined),
  );
}

export async function rejectCountAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    rejectCount(ctx, countId, formValues(formData)),
  );
}

export async function cancelCountAction(
  orgSlug: string,
  countId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => cancelCount(ctx, countId));
}

export async function revalueAction(
  orgSlug: string,
  warehouseId: string,
  productId: string,
  previous: ActionState,
  formData: FormData,
) {
  return postAndShow(orgSlug, previous, formData, (ctx, input) =>
    // The product and warehouse come from the page URL (validated again in the service).
    revalueStock(ctx, { ...input, warehouseId, productId }),
  );
}

// ─── Shipments ───

export async function createShipmentAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createShipment(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/inventory/shipments/${id}`);
  return state;
}

export async function addShipmentLineAction(
  orgSlug: string,
  shipmentId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addShipmentLine(ctx, shipmentId, formValues(formData));
  });
}

export async function removeShipmentLineAction(
  orgSlug: string,
  shipmentId: string,
  lineId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    removeShipmentLine(ctx, shipmentId, lineId),
  );
}

export async function dispatchShipmentAction(
  orgSlug: string,
  shipmentId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await dispatchShipment(ctx, shipmentId);
  });
}

export async function receiveShipmentAction(
  orgSlug: string,
  shipmentId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    const values = formValues(formData);
    const lines: Array<Record<string, string>> = [];
    const header: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      const m = /^lines\.(\d{1,3})\.([A-Za-z]+)$/.exec(key);
      if (m) (lines[Number(m[1])] ??= {})[m[2]] = value;
      else header[key] = value;
    }
    await receiveShipment(ctx, shipmentId, { ...header, lines: lines.filter(Boolean) });
  });
}

export async function cancelShipmentAction(
  orgSlug: string,
  shipmentId: string,
  previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    cancelShipment(ctx, shipmentId, formValues(formData)),
  );
}
