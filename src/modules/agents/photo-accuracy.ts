import "server-only";
import { assertPermission } from "@/modules/access/authorize";
import type { CapturedLine } from "@/modules/invoices/capture";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import { addUp, checkInvoice, type InvoiceCheck } from "./photo-accuracy-rules";

/**
 * How well reading documents from photos held up (DECISIONS.md ADR-289),
 * for settings managers, over the last months in the organization's time
 * zone: for supplier invoices read from a photo (ADR-273) and since posted,
 * the lines kept as Claude filled them, corrected, removed or added by hand,
 * and headers corrected, by month and by supplier; for count sheets read
 * from a photo (ADR-276), rows read, filled and left for a person; and the
 * tokens the invoice readings used. Temperature logs and menus read from a
 * photo become a file a person checks before uploading, so they are not
 * measured. Reads only.
 */

const month = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" })
    .format(d)
    .slice(0, 7);

export async function photoAccuracy(ctx: TenantContext, months = 6, now = new Date()) {
  assertPermission(ctx.grants, "org.settings.manage");
  const tz = ctx.timeZone;
  const keys: string[] = [];
  const [y, m] = month(now, tz).split("-").map(Number) as [number, number];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    keys.push(d.toISOString().slice(0, 7));
  }
  // A day early, then filtered by the month in the organization's zone.
  const since = new Date(Date.parse(`${keys[0]}-01T00:00:00Z`) - 86_400_000);
  const { captures, counts } = await withTenantTx(ctx.organizationId, async (tx) => ({
    captures: await tx.supplierInvoiceCapture.findMany({
      where: { organizationId: ctx.organizationId, createdAt: { gte: since } },
      select: {
        createdAt: true,
        header: true,
        lines: true,
        inputTokens: true,
        outputTokens: true,
        invoice: {
          select: {
            status: true,
            supplierInvoiceNo: true,
            invoiceDate: true,
            supplier: { select: { code: true, name: true } },
            lines: { select: { lineNo: true, quantity: true, unitPrice: true } },
          },
        },
      },
    }),
    counts: await tx.auditEvent.findMany({
      where: {
        organizationId: ctx.organizationId,
        action: "stock_count.read_from_photo",
        occurredAt: { gte: since },
      },
      select: { occurredAt: true, changes: true },
    }),
  }));

  const checked: Array<{ month: string; supplier: string; check: InvoiceCheck }> = [];
  const read = new Map<string, { read: number; waiting: number; tokens: number }>();
  for (const c of captures) {
    const k = month(c.createdAt, tz);
    if (!keys.includes(k)) continue;
    const r = read.get(k) ?? { read: 0, waiting: 0, tokens: 0 };
    r.read++;
    r.tokens += c.inputTokens + c.outputTokens;
    read.set(k, r);
    if (c.invoice.status === "DRAFT") r.waiting++;
    if (c.invoice.status !== "POSTED") continue;
    const lines = c.lines as unknown as CapturedLine[];
    // Readings from before ADR-289 did not keep what they filled in: not judged.
    if (lines.some((l) => l.status === "ADDED" && !l.entered)) continue;
    const header = c.header as { invoiceNumber?: string | null; invoiceDate?: string | null };
    checked.push({
      month: k,
      supplier: c.invoice.supplier.code,
      check: checkInvoice({
        filled: lines.flatMap((l) => l.entered ?? []),
        notFilled: lines.filter((l) => l.status === "NOT_MATCHED" || l.status === "NOT_ADDED")
          .length,
        posted: c.invoice.lines,
        read: {
          invoiceNumber: header.invoiceNumber ?? null,
          invoiceDate: header.invoiceDate ?? null,
        },
        final: {
          invoiceNumber: c.invoice.supplierInvoiceNo,
          invoiceDate: c.invoice.invoiceDate.toISOString().slice(0, 10),
        },
      }),
    });
  }
  const sheets = new Map<string, { sheets: number; read: number; filled: number; left: number }>();
  for (const e of counts) {
    const k = month(e.occurredAt, tz);
    if (!keys.includes(k)) continue;
    const ch = (e.changes ?? {}) as {
      read?: number;
      counted?: number;
      added?: number;
      notMatched?: number;
    };
    const s = sheets.get(k) ?? { sheets: 0, read: 0, filled: 0, left: 0 };
    s.sheets++;
    s.read += ch.read ?? 0;
    s.filled += (ch.counted ?? 0) + (ch.added ?? 0);
    s.left += ch.notMatched ?? 0;
    sheets.set(k, s);
  }
  const suppliers = [...new Set(checked.map((c) => c.supplier))].sort();
  return {
    months: keys.map((k) => ({
      month: k,
      invoices: {
        read: read.get(k)?.read ?? 0,
        waiting: read.get(k)?.waiting ?? 0,
        tokens: read.get(k)?.tokens ?? 0,
        ...addUp(checked.filter((c) => c.month === k).map((c) => c.check)),
      },
      counts: sheets.get(k) ?? { sheets: 0, read: 0, filled: 0, left: 0 },
    })),
    suppliers: suppliers
      .map((code) => ({
        supplier: code,
        ...addUp(checked.filter((c) => c.supplier === code).map((c) => c.check)),
      }))
      // The ones people corrected most first.
      .sort((a, b) => (a.keptPercent ?? 101) - (b.keptPercent ?? 101)),
  };
}
export type PhotoAccuracy = Awaited<ReturnType<typeof photoAccuracy>>;
