"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ActionState } from "@/components/forms/action-state";
import {
  addAuditFinding,
  cancelAudit,
  completeAudit,
  investigateComplaint,
  logComplaint,
  planAudit,
  raiseComplaintNonConformance,
  resolveComplaint,
} from "@/modules/foodsafety/quality";
import {
  addTemplateQuestion,
  createAuditTemplate,
  removeTemplateQuestion,
  saveAuditAnswers,
} from "@/modules/foodsafety/audit-templates";
import { formValues } from "@/server/actions/handle";
import { tenantMutation } from "@/server/actions/tenant";

export async function planAuditAction(orgSlug: string, previous: ActionState, formData: FormData) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await planAudit(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/audits/${id}`);
  return state;
}

export async function addFindingAction(
  orgSlug: string,
  auditId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addAuditFinding(ctx, auditId, formValues(formData));
  });
}

export async function completeAuditAction(
  orgSlug: string,
  auditId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    completeAudit(ctx, auditId, formValues(formData)),
  );
}

export async function cancelAuditAction(
  orgSlug: string,
  auditId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    cancelAudit(ctx, auditId, formValues(formData)),
  );
}

export async function logComplaintAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await logComplaint(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/complaints/${id}`);
  return state;
}

export async function investigateComplaintAction(
  orgSlug: string,
  complaintId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    investigateComplaint(ctx, complaintId, formValues(formData)),
  );
}

export async function resolveComplaintAction(
  orgSlug: string,
  complaintId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    resolveComplaint(ctx, complaintId, formValues(formData)),
  );
}

export async function raiseComplaintNcAction(
  orgSlug: string,
  complaintId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await raiseComplaintNonConformance(ctx, complaintId);
  });
}

// ─── Audit templates (ADR-307) ───

export async function createAuditTemplateAction(
  orgSlug: string,
  previous: ActionState,
  formData: FormData,
) {
  let id = "";
  const state = await tenantMutation(orgSlug, previous, formData, async (ctx) => {
    id = (await createAuditTemplate(ctx, formValues(formData))).id;
  });
  if (state.ok) redirect(`/o/${orgSlug}/food-safety/audits/templates/${id}`);
  return state;
}

export async function addAuditQuestionAction(
  orgSlug: string,
  templateId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await addTemplateQuestion(ctx, templateId, formValues(formData));
  });
}

export async function removeAuditQuestionAction(
  orgSlug: string,
  templateId: string,
  questionId: string,
  previous: ActionState,
  formData: FormData,
) {
  return tenantMutation(orgSlug, previous, formData, (ctx) =>
    removeTemplateQuestion(ctx, templateId, questionId),
  );
}

/** The answers sent as answers.N.questionId / answer / note; unanswered questions are left out. */
export async function saveAuditAnswersAction(
  orgSlug: string,
  auditId: string,
  previous: ActionState,
  formData: FormData,
) {
  const t = await getTranslations("auditTemplates");
  const v = formValues(formData);
  const answers: Array<{ questionId: string; answer: string; note: string }> = [];
  for (let i = 0; v[`answers.${i}.questionId`] !== undefined; i++)
    if (v[`answers.${i}.answer`])
      answers.push({
        questionId: v[`answers.${i}.questionId`],
        answer: v[`answers.${i}.answer`],
        note: v[`answers.${i}.note`] ?? "",
      });
  return tenantMutation(orgSlug, previous, formData, async (ctx) => {
    await saveAuditAnswers(ctx, auditId, { answers });
    return { message: t("answersSaved") };
  });
}
