import "server-only";
import { z } from "zod";
import { hasPermission, holdsAnyGrant } from "@/modules/access/authorize";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { askAsJson } from "@/modules/assistant/documents";
import { connectedAssistant } from "@/modules/assistant/service";
import { optionalUuidSchema } from "@/modules/shared/schemas";
import type { TenantContext } from "@/modules/tenancy/context";
import { withinLimit } from "@/modules/usage/service";
import { withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, conflict, forbidden, validationFailed } from "@/server/errors";
import {
  HACCP_SCHEMA,
  haccpRequestSchema,
  haccpSystemPrompt,
  parseHaccp,
  parseSop,
  SOP_SCHEMA,
  sopContent,
  sopRequestSchema,
  sopSystemPrompt,
  type DraftLanguage,
} from "./ai-draft-rules";
import { createFsDocument } from "./documents";
import { addHaccpHazard, addHaccpStep, createHaccpPlan } from "./haccp";

/**
 * AI drafts (DECISIONS.md ADR-304). Claude writes a first draft of an SOP or
 * a HACCP plan outline with the organization's own connection (ADR-122) and
 * metered tokens (ADR-146); the draft is saved through document control
 * (ADR-097) or the HACCP builder (ADR-096) as an ordinary draft, which only
 * someone other than its author can approve. Each draft keeps what was asked,
 * the model, and what must be verified.
 */

const languageSchema = z.enum(["en", "ar"]).catch("en");

const canManageAt = (ctx: TenantContext, branchId: string | undefined) =>
  branchId
    ? hasPermission(ctx.grants, "foodsafety.manage", { branchId })
    : hasPermission(ctx.grants, "foodsafety.manage");

/** The connection, checked before anything is spent. */
async function readyAssistant(ctx: TenantContext) {
  const assistant = await connectedAssistant(ctx.organizationId);
  if (!assistant)
    throw businessRuleViolation("ASSISTANT_NOT_CONNECTED", "The assistant is not switched on");
  if (!(await withinLimit(ctx.organizationId, "aiTokensPerMonth")))
    throw businessRuleViolation("USAGE_LIMIT_REACHED", "The monthly AI limit is reached");
  return assistant;
}

/** Whether drafting is offered: the assistant is on and the person manages food safety somewhere. */
export async function canDraftWithAi(ctx: TenantContext) {
  return (
    holdsAnyGrant(ctx.grants, "foodsafety.manage") &&
    (await connectedAssistant(ctx.organizationId)) !== null
  );
}

const sopInput = sopRequestSchema.extend({
  code: z.string().trim().toUpperCase(),
  type: z.enum(["SOP", "WORK_INSTRUCTION", "POLICY"]).catch("SOP"),
  branchId: optionalUuidSchema,
  language: languageSchema,
});

/** Draft an SOP into a new food safety document (version 1, a draft). Returns the document. */
export async function draftSop(ctx: TenantContext, rawInput: unknown) {
  const parsed = sopInput.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  if (!canManageAt(ctx, v.branchId)) throw forbidden();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(v.code))
    throw validationFailed(
      new z.ZodError([{ code: "custom", path: ["code"], message: "invalidCode", input: v.code }]),
    );
  await withTenantTx(ctx.organizationId, async (tx) => {
    if (await tx.fsDocument.count({ where: { organizationId: ctx.organizationId, code: v.code } }))
      throw conflict("A document with this code exists", { field: "code", reason: "codeTaken" });
  });
  const assistant = await readyAssistant(ctx);
  const result = await askAsJson(ctx.organizationId, assistant, {
    system: sopSystemPrompt(v.language),
    schema: SOP_SCHEMA,
    instruction: `Draft an SOP for: ${v.topic}`,
    parse: parseSop,
    declined: "The model declined to draft this.",
    tooLong: "The draft was too long.",
  });
  if (!result.read)
    throw businessRuleViolation("AI_DRAFT_FAILED", result.error ?? "No draft", { field: "topic" });
  const d = result.read;
  const doc = await createFsDocument(ctx, {
    code: v.code,
    title: d.title,
    type: v.type,
    branchId: v.branchId ?? "",
    content: sopContent(d, v.topic, v.language),
    changeSummary: "AI draft",
  });
  await keep(ctx, "SOP", doc.id, v.topic, result, d.verifyPoints);
  return doc;
}

const haccpInput = haccpRequestSchema.extend({
  code: z.string().trim().toUpperCase(),
  name: z.string().trim().min(1, { error: "required" }).max(160, { error: "tooLong" }),
  branchId: optionalUuidSchema,
  language: languageSchema,
});

/**
 * Draft a HACCP plan outline: scope, process steps and the hazards to assess
 * at each. Control points, critical limits and the decision tree are left to
 * the HACCP team. Returns the plan.
 */
export async function draftHaccpPlan(ctx: TenantContext, rawInput: unknown) {
  const parsed = haccpInput.safeParse(rawInput);
  if (!parsed.success) throw validationFailed(parsed.error);
  const v = parsed.data;
  if (!canManageAt(ctx, v.branchId)) throw forbidden();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,29}$/.test(v.code))
    throw validationFailed(
      new z.ZodError([{ code: "custom", path: ["code"], message: "invalidCode", input: v.code }]),
    );
  await withTenantTx(ctx.organizationId, async (tx) => {
    if (await tx.haccpPlan.count({ where: { organizationId: ctx.organizationId, code: v.code } }))
      throw conflict("A plan with this code exists", { field: "code", reason: "codeTaken" });
  });
  const assistant = await readyAssistant(ctx);
  const result = await askAsJson(ctx.organizationId, assistant, {
    system: haccpSystemPrompt(v.language),
    schema: HACCP_SCHEMA,
    instruction: `Draft a HACCP plan outline for "${v.name}": ${v.description}`,
    parse: parseHaccp,
    declined: "The model declined to draft this.",
    tooLong: "The draft was too long.",
  });
  if (!result.read)
    throw businessRuleViolation("AI_DRAFT_FAILED", result.error ?? "No draft", {
      field: "description",
    });
  const d = result.read;
  const plan = await createHaccpPlan(ctx, {
    code: v.code,
    name: v.name,
    branchId: v.branchId ?? "",
    scope: d.scope,
    intendedUse: d.intendedUse,
  });
  const stepIds: string[] = [];
  for (const s of d.steps)
    stepIds.push(
      (await addHaccpStep(ctx, plan.id, { name: s.name, description: s.description })).id,
    );
  for (const h of d.hazards)
    await addHaccpHazard(ctx, plan.id, {
      stepId: stepIds[h.step - 1],
      type: h.type,
      description: h.description,
      likelihood: String(h.likelihood),
      severity: String(h.severity),
      controlMeasures: h.controlMeasures,
    });
  await keep(ctx, "HACCP_PLAN", plan.id, `${v.name}: ${v.description}`, result, d.verifyPoints);
  return plan;
}

async function keep(
  ctx: TenantContext,
  kind: "SOP" | "HACCP_PLAN",
  entityId: string,
  request: string,
  result: { model: string; inputTokens: number; outputTokens: number },
  verifyPoints: string[],
) {
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.aiDraft.create({
      data: {
        organizationId: ctx.organizationId,
        kind,
        entityId,
        request,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        verifyPoints,
        createdByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "ai_draft.created",
      entityType: kind === "SOP" ? "fs_document" : "haccp_plan",
      entityId,
      changes: { kind, model: result.model, request },
    });
  });
}

/** The AI draft behind a document or plan, if it began as one. */
export async function aiDraftFor(ctx: TenantContext, kind: "SOP" | "HACCP_PLAN", entityId: string) {
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.aiDraft.findFirst({
      where: { organizationId: ctx.organizationId, kind, entityId },
      select: { model: true, request: true, verifyPoints: true, createdAt: true },
    }),
  );
}

export type { DraftLanguage };
