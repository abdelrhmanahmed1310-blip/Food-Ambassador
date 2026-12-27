import "server-only";
import { letterheadInTx } from "@/modules/documents/service";
import type { TenantContext } from "@/modules/tenancy/context";
import { withTenantTx } from "@/server/db/transactions";
import type { ReportFrame } from "./food-safety";

/** The organization's letterhead and the person generating a report (ADR-314). */
export async function reportFrame(ctx: TenantContext, language: "en" | "ar"): Promise<ReportFrame> {
  return withTenantTx(ctx.organizationId, async (tx) => {
    const letterhead = await letterheadInTx(tx, ctx, null);
    const user = await tx.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
    return {
      language,
      organization: {
        name: letterhead.legalName || ctx.organizationName,
        lines: letterhead.address,
      },
      generatedBy: user?.name ?? "—",
      generatedAt: new Date(),
    };
  });
}
