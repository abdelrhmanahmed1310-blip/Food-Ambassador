import { beforeAll, describe, expect, it } from "vitest";
import { createProduct, listUnits } from "@/modules/catalog/service";
import { businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import { agentsBriefing } from "./briefing";
import { weeklyAgentDigest } from "./digest";
import { nextMonday } from "./digest-rules";
import { runAgentNow, updateAgent } from "./service";

/** What still keeps agents from their work, in the briefing and the weekly summary (ADR-248). */

let ctx: TenantContext;

beforeAll(async () => {
  ({ ctx } = await createTenant("setup-gaps"));
  const units = Object.fromEntries((await listUnits(ctx)).map((u) => [u.code, u.id]));
  await createProduct(ctx, {
    sku: "RICE",
    nameEn: "Rice",
    type: "RAW_MATERIAL",
    baseUomId: units.kg,
  });
  await createProduct(ctx, {
    sku: "RICE-2",
    nameEn: "rice",
    type: "RAW_MATERIAL",
    baseUomId: units.kg,
  });
});

describe("setup and data gaps", () => {
  it("lists switched-on agents that are not ready, for settings managers", async () => {
    expect((await agentsBriefing(ctx)).needsSetup).toEqual([]);
    await updateAgent(ctx, "DAILY_CLOSE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
    expect((await agentsBriefing(ctx)).needsSetup).toEqual([
      { agent: "DAILY_CLOSE", missing: ["REGISTERS"] },
    ]);
    // A branch manager-like reader is not told about organization setup.
    const analyst = (await addMember(ctx, "analyst", {}, "gaps-analyst")).ctx;
    expect((await agentsBriefing(analyst)).needsSetup).toBeUndefined();
  });

  it("gives the catalog gaps from the latest master data run", async () => {
    expect((await agentsBriefing(ctx)).dataQuality).toBeUndefined();
    await updateAgent(ctx, "MASTER_DATA", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
    await runAgentNow(ctx, "MASTER_DATA");
    expect((await agentsBriefing(ctx)).dataQuality).toMatchObject({
      noSupplierPrice: 2,
      noAllergens: 2,
      noCategory: 2,
      duplicateGroups: 1,
      total: 7,
    });
  });

  it("puts both in the weekly summary", async () => {
    const monday = nextMonday(businessDate(ctx.timeZone));
    await weeklyAgentDigest(ctx.organizationId, monday);
    const n = await getDb().notification.findFirstOrThrow({
      where: {
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        kind: "AGENT_WEEKLY_DIGEST",
      },
    });
    expect(n.params).toMatchObject({ setup: 1, dataGaps: 7 });
  });
});
