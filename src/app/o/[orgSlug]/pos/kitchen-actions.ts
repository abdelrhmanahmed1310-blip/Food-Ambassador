"use server";

import type { ActionState } from "@/components/forms/action-state";
import {
  bumpTicket,
  createStation,
  recallTicket,
  removeRoute,
  setRoute,
} from "@/modules/pos/kitchen";
import { completeProduction } from "@/modules/production/service";
import { recordKitchenWaste } from "@/modules/pos/kitchen-waste";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

type S = ActionState;

export async function createStationAction(orgSlug: string, previous: S, formData: FormData) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await createStation(ctx, formValues(formData));
  });
}

export async function setRouteAction(
  orgSlug: string,
  stationId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    setRoute(ctx, stationId, formValues(formData)),
  );
}

export async function removeRouteAction(
  orgSlug: string,
  routeId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => removeRoute(ctx, routeId));
}

export async function bumpAction(
  orgSlug: string,
  ticketId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => bumpTicket(ctx, ticketId));
}

/** A batch on the prep list is made as planned (ADR-297). */
export async function prepDoneAction(
  orgSlug: string,
  orderId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await completeProduction(ctx, orderId, { idempotencyKey: `prep-list:${orderId}` });
  });
}

/** Food thrown away, written off from the branch's selling warehouse (ADR-298). */
export async function kitchenWasteAction(
  orgSlug: string,
  stationId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await recordKitchenWaste(ctx, stationId, formValues(formData));
  });
}

export async function recallAction(
  orgSlug: string,
  ticketId: string,
  previous: S,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) => recallTicket(ctx, ticketId));
}
