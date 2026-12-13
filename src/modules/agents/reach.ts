import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { TenantContext } from "@/modules/tenancy/context";
import type { Tx } from "@/server/db/transactions";
import { branchReachOf } from "./reach-rules";

/**
 * The branches whose own runs this person sees (ADR-212), or null for every
 * branch. A warehouse-level role reaches the warehouse's branch.
 */
export async function reachBranchIdsInTx(tx: Tx, ctx: TenantContext): Promise<string[] | null> {
  const reach = branchReachOf(ctx.grants);
  if (reach.all) return null;
  const viaWarehouses = reach.warehouseIds.length
    ? await tx.warehouse.findMany({
        where: { organizationId: ctx.organizationId, id: { in: reach.warehouseIds } },
        select: { branchId: true },
      })
    : [];
  return [...new Set([...reach.branchIds, ...viaWarehouses.map((w) => w.branchId)])];
}

/** Runs within reach: organization runs and the reached branches' own runs. */
export function runReachWhere(branchIds: string[] | null): Prisma.AgentRunWhereInput {
  return branchIds === null ? {} : { OR: [{ branchId: null }, { branchId: { in: branchIds } }] };
}
