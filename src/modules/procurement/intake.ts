import "server-only";
import { assertPermission, hasPermission } from "@/modules/access/authorize";
import type { AttachmentType } from "@/modules/attachments/rules";
import { screenFile, uploadAttachment } from "@/modules/attachments/service";
import { actorOf, recordAudit } from "@/modules/audit/service";
import { readDocumentAsJson } from "@/modules/assistant/documents";
import { connectedAssistant } from "@/modules/assistant/service";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { withinLimit } from "@/modules/usage/service";
import { withSystemTx, withTenantTx } from "@/server/db/transactions";
import { businessRuleViolation, notFound } from "@/server/errors";
import { addSupplierDocument } from "./compliance";
import {
  INTAKE_SCHEMA,
  INTAKE_SYSTEM_PROMPT,
  intakeWarnings,
  parseIntake,
  proposedNote,
  type IntakeRead,
} from "./intake-rules";

/**
 * Supplier certificates, licences and lab reports read from a photo or PDF
 * (DECISIONS.md ADR-305). Claude transcribes the document with the
 * organization's own connection (ADR-122) and metered tokens (ADR-146); the
 * read waits, with the file, until a person reviews every field and confirms
 * it. Only then does it become a supplier document (ADR-091) with the file as
 * its attachment, and its expiry is tracked as any other. Nothing is judged
 * genuine or valid by the system.
 */

/** Unconfirmed reads and their files are dropped after this long. */
export const INTAKE_KEEP_HOURS = 48;

export async function readSupplierDocumentIntake(
  ctx: TenantContext,
  supplierId: string,
  file: { name: string; bytes: Uint8Array },
) {
  assertPermission(ctx.grants, "suppliers.manage");
  const supplier = await withTenantTx(ctx.organizationId, (tx) =>
    tx.supplier.findFirst({
      where: { organizationId: ctx.organizationId, id: supplierId },
      select: { id: true },
    }),
  );
  if (!supplier) throw notFound("Supplier");
  // Size, type and virus scan before anything is sent out.
  const screened = await screenFile(ctx, file, { entityType: "SUPPLIER_DOCUMENT" });
  const assistant = await connectedAssistant(ctx.organizationId);
  if (!assistant)
    throw businessRuleViolation("ASSISTANT_NOT_CONNECTED", "The assistant is not switched on");
  if (!(await withinLimit(ctx.organizationId, "aiTokensPerMonth")))
    throw businessRuleViolation("USAGE_LIMIT_REACHED", "The monthly AI limit is reached");
  const result = await readDocumentAsJson(
    ctx.organizationId,
    assistant,
    { bytes: file.bytes, contentType: screened.contentType as AttachmentType },
    {
      system: INTAKE_SYSTEM_PROMPT,
      schema: INTAKE_SCHEMA,
      instruction: "Transcribe this supplier document.",
      parse: parseIntake,
    },
  );
  if (!result.read)
    throw businessRuleViolation("INTAKE_UNREADABLE", result.error ?? "Unreadable", {
      field: "file",
    });
  return withTenantTx(ctx.organizationId, async (tx) => {
    const intake = await tx.documentIntake.create({
      data: {
        organizationId: ctx.organizationId,
        supplierId: supplier.id,
        fileName: file.name.slice(0, 200),
        contentType: screened.contentType,
        content: Buffer.from(file.bytes),
        read: result.read as object,
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.document_read",
      entityType: "supplier",
      entityId: supplier.id,
      changes: { intakeId: intake.id, model: result.model, type: result.read!.documentType.value },
    });
    return intake;
  });
}

/** The read for review: every field with its confidence, warnings, and the values proposed. */
export async function getIntake(ctx: TenantContext, supplierId: string, intakeId: string) {
  assertPermission(ctx.grants, "suppliers.manage");
  return withTenantTx(ctx.organizationId, async (tx) => {
    const intake = await tx.documentIntake.findFirst({
      where: { organizationId: ctx.organizationId, supplierId, id: intakeId },
      select: {
        id: true,
        fileName: true,
        read: true,
        model: true,
        status: true,
        documentId: true,
        createdAt: true,
        supplier: { select: { id: true, name: true, nameAr: true, code: true } },
      },
    });
    if (!intake) throw notFound("Read document");
    const read = intake.read as unknown as IntakeRead;
    const today = businessDate(ctx.timeZone);
    return {
      ...intake,
      read,
      warnings: intakeWarnings(read, [intake.supplier.name, intake.supplier.nameAr], today),
      defaults: {
        type: read.documentType.value,
        title: read.title.value ?? "",
        number: read.number.value ?? "",
        issuedOn: read.issuedOn.value ?? "",
        expiresOn: read.expiresOn.value ?? "",
        note: proposedNote(read),
      },
    };
  });
}

async function openIntake(ctx: TenantContext, supplierId: string, intakeId: string) {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const intake = await tx.documentIntake.findFirst({
      where: { organizationId: ctx.organizationId, supplierId, id: intakeId },
      select: { id: true, status: true, fileName: true, content: true },
    });
    if (!intake) throw notFound("Read document");
    if (intake.status !== "READ" || !intake.content)
      throw businessRuleViolation("INTAKE_DECIDED", "This read was already confirmed or discarded");
    return intake;
  });
}

/**
 * The person confirms what they checked (the form, not the read): it becomes
 * a supplier document with the file attached, and the kept file is dropped.
 */
export async function confirmIntake(
  ctx: TenantContext,
  supplierId: string,
  intakeId: string,
  rawInput: unknown,
) {
  assertPermission(ctx.grants, "suppliers.manage");
  const intake = await openIntake(ctx, supplierId, intakeId);
  const doc = await addSupplierDocument(ctx, supplierId, rawInput);
  await uploadAttachment(
    ctx,
    { entityType: "SUPPLIER_DOCUMENT", entityId: doc.id },
    { name: intake.fileName, bytes: new Uint8Array(intake.content!) },
  );
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.documentIntake.update({
      where: { id: intake.id },
      data: {
        status: "CONFIRMED",
        documentId: doc.id,
        content: null,
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.document_read_confirmed",
      entityType: "supplier",
      entityId: supplierId,
      changes: { intakeId: intake.id, documentId: doc.id },
    });
  });
  return doc;
}

export async function discardIntake(ctx: TenantContext, supplierId: string, intakeId: string) {
  assertPermission(ctx.grants, "suppliers.manage");
  const intake = await openIntake(ctx, supplierId, intakeId);
  await withTenantTx(ctx.organizationId, async (tx) => {
    await tx.documentIntake.update({
      where: { id: intake.id },
      data: {
        status: "DISCARDED",
        content: null,
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
      },
    });
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.document_read_discarded",
      entityType: "supplier",
      entityId: supplierId,
      changes: { intakeId: intake.id },
    });
  });
}

/** Reads waiting for review on a supplier. */
export async function openIntakes(ctx: TenantContext, supplierId: string) {
  if (!hasPermission(ctx.grants, "suppliers.manage")) return [];
  return withTenantTx(ctx.organizationId, (tx) =>
    tx.documentIntake.findMany({
      where: { organizationId: ctx.organizationId, supplierId, status: "READ" },
      select: { id: true, fileName: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
  );
}

/** Daily: unconfirmed reads older than two days lose their file (ADR-305). */
export async function expireIntakes(now = new Date()) {
  const before = new Date(now.getTime() - INTAKE_KEEP_HOURS * 3_600_000);
  return withSystemTx(async (tx) => {
    const r = await tx.documentIntake.updateMany({
      where: { status: "READ", createdAt: { lt: before } },
      data: { status: "EXPIRED", content: null, decidedAt: now },
    });
    return { expired: r.count };
  });
}
