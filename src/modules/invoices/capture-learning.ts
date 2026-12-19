import "server-only";
import { actorOf, recordAudit } from "@/modules/audit/service";
import type { TenantContext } from "@/modules/tenancy/context";
import type { Tx } from "@/server/db/transactions";
import { pairCorrections, withReadName, type UnmatchedRead } from "./capture-learning-rules";
import { normalizeName } from "./capture-rules";

/**
 * Learn from a posted invoice that was read from a photo (DECISIONS.md
 * ADR-292): a read line that matched no product and a line the person added
 * by hand with the same quantity are the same goods. The supplier's code on
 * it becomes the supplier item's code when it has none and no other item of
 * that supplier uses it; otherwise its wording is remembered. The next photo
 * from the supplier then matches by itself. Runs in the posting's
 * transaction; learns nothing for invoices typed by hand.
 */
export async function learnFromPostedInvoiceInTx(tx: Tx, ctx: TenantContext, invoiceId: string) {
  const org = ctx.organizationId;
  const capture = await tx.supplierInvoiceCapture.findUnique({
    where: { organizationId_invoiceId: { organizationId: org, invoiceId } },
    select: {
      lines: true,
      invoice: {
        select: {
          supplierId: true,
          lines: {
            where: { kind: "GOODS", productId: { not: null } },
            select: { lineNo: true, productId: true, quantity: true },
          },
        },
      },
    },
  });
  if (!capture) return [];
  const read = capture.lines as unknown as Array<
    UnmatchedRead & { status: string; reason: string | null; entered?: Array<{ lineNo: number }> }
  >;
  const filledNos = new Set(read.flatMap((l) => (l.entered ?? []).map((e) => e.lineNo)));
  const filledOld = new Set(
    read.flatMap((l) => (l as { invoiceLineNos?: number[] }).invoiceLineNos ?? []),
  );
  const unmatched = read.filter(
    (l) => l.status === "NOT_MATCHED" && (l.reason === "NO_PRODUCT" || l.reason === "AMBIGUOUS"),
  );
  const hand = capture.invoice.lines
    .filter((l) => !filledNos.has(l.lineNo) && !filledOld.has(l.lineNo))
    .map((l) => ({ productId: l.productId!, quantity: l.quantity }));
  const learned: Array<{ productId: string; code: string | null; name: string | null }> = [];
  for (const pair of pairCorrections(unmatched, hand)) {
    const item = await tx.supplierProduct.findFirst({
      where: {
        organizationId: org,
        supplierId: capture.invoice.supplierId,
        productId: pair.productId,
        archivedAt: null,
      },
      select: { id: true, supplierSku: true, readNames: true },
    });
    if (!item) continue;
    const code = pair.read.supplierCode?.trim().slice(0, 60) || null;
    if (code && !item.supplierSku) {
      const taken = await tx.supplierProduct.count({
        where: {
          organizationId: org,
          supplierId: capture.invoice.supplierId,
          supplierSku: { equals: code, mode: "insensitive" },
        },
      });
      if (taken === 0) {
        await tx.supplierProduct.update({ where: { id: item.id }, data: { supplierSku: code } });
        learned.push({ productId: pair.productId, code, name: null });
        continue;
      }
    }
    const names = withReadName(
      item.readNames,
      pair.read.description,
      (a, b) => normalizeName(a) === normalizeName(b),
    );
    if (!names) continue;
    await tx.supplierProduct.update({ where: { id: item.id }, data: { readNames: names } });
    learned.push({ productId: pair.productId, code: null, name: pair.read.description });
  }
  if (learned.length)
    await recordAudit(tx, actorOf(ctx), {
      action: "supplier.learned_from_photo",
      entityType: "supplier",
      entityId: capture.invoice.supplierId,
      changes: { invoiceId, learned },
    });
  return learned;
}
