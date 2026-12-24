import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { getDb } from "@/server/db/client";
import { addMember, createTenant } from "../../../test/support/factories";
import {
  cancelSample,
  getSample,
  labOutOfSpec,
  listSamples,
  markSampleSent,
  planSample,
  recordSampleResults,
} from "./lab";

/** Laboratory samples and results (ADR-309). */

let ctx: TenantContext;
let cairo: string;
let giza: string;
const today = () => businessDate(ctx.timeZone);

async function expectRule(promise: Promise<unknown>, rule: string) {
  try {
    await promise;
  } catch (e) {
    const err = e as { code?: string; details?: { rule?: string } };
    expect(err.details?.rule ?? err.code).toBe(rule);
    return;
  }
  throw new Error(`Expected ${rule}`);
}
const sample = (branchId: string, over: Record<string, string> = {}) => ({
  branchId,
  sampleType: "SURFACE_SWAB",
  description: "Slicer blade after cleaning",
  laboratory: "City Lab",
  plannedOn: today(),
  ...over,
});

beforeAll(async () => {
  ({ ctx } = await createTenant("lab"));
  cairo = (await createBranch(ctx, { code: "CAI", name: "Cairo", type: "RESTAURANT" })).id;
  giza = (await createBranch(ctx, { code: "GIZ", name: "Giza", type: "RESTAURANT" })).id;
});

describe("lab samples (ADR-309)", () => {
  it("plans, sends and results a sample; all in spec opens nothing", async () => {
    const s = await planSample(ctx, sample(cairo));
    expect(s.number).toMatch(/^LAB-\d{4}-\d{6}$/);
    await expectRule(
      recordSampleResults(ctx, s.id, { results: [{ parameter: "x", resultText: "y" }] }),
      "LAB_SAMPLE_STATUS",
    );
    await markSampleSent(ctx, s.id, { sentOn: today(), labReference: "CL-991" });
    const r = await recordSampleResults(ctx, s.id, {
      results: [
        {
          parameter: "Total viable count",
          resultText: "40",
          value: "40",
          unit: "cfu/cm²",
          specMax: "100",
        },
        { parameter: "Listeria spp.", resultText: "Not detected", labOutcome: "PASS" },
        { parameter: "Coliforms", resultText: "<10" },
      ],
    });
    expect(r).toEqual({ failed: 0, nonConformance: null });
    const view = await getSample(ctx, s.id);
    expect(view.sample.status).toBe("RESULTED");
    expect(view.sample.results.map((x) => [x.outcome, x.outcomeSource])).toEqual([
      ["PASS", "CALCULATED"],
      ["PASS", "LAB"],
      ["NOT_STATED", "LAB"],
    ]);
  });

  it("a result out of specification opens one non-conformance listing what failed", async () => {
    const s = await planSample(
      ctx,
      sample(cairo, { sampleType: "WATER", description: "Ice machine water" }),
    );
    await markSampleSent(ctx, s.id, { sentOn: today() });
    const r = await recordSampleResults(ctx, s.id, {
      results: [
        { parameter: "E. coli", resultText: "Detected", labOutcome: "FAIL" },
        { parameter: "pH", resultText: "9.1", value: "9.1", specMin: "6.5", specMax: "8.5" },
        { parameter: "Turbidity", resultText: "0.4", value: "0.4", specMax: "1" },
      ],
    });
    expect(r.failed).toBe(2);
    const nc = await getDb().nonConformance.findUniqueOrThrow({
      where: { id: r.nonConformance!.id },
    });
    expect(nc).toMatchObject({ severity: "HIGH", source: "LAB" });
    expect(nc.description).toContain("E. coli: Detected");
    expect(nc.description).toContain("pH: 9.1 (limit 6.5–8.5)");
    expect(nc.description).not.toContain("Turbidity");
    expect((await getSample(ctx, s.id)).sample.nonConformance?.id).toBe(nc.id);
    expect(await labOutOfSpec(ctx)).toEqual({ resulted: 2, failed: 1 });
  });

  it("flags overdue samples, cancels with a reason, and keeps branches apart", async () => {
    const late = await planSample(ctx, sample(giza, { plannedOn: addDays(today(), -3) }));
    expect((await listSamples(ctx, { open: true })).find((x) => x.id === late.id)!.overdue).toBe(
      true,
    );
    await expectRule(
      markSampleSent(ctx, late.id, { sentOn: addDays(today(), 2) }),
      "LAB_SENT_IN_FUTURE",
    );
    const lead = await addMember(ctx, "food_safety", { scopeType: "BRANCH", branchId: cairo });
    expect((await listSamples(lead.ctx)).some((x) => x.id === late.id)).toBe(false);
    await expectRule(planSample(lead.ctx, sample(giza)), "NOT_FOUND");
    await cancelSample(ctx, late.id, { note: "Machine replaced" });
    expect((await getSample(ctx, late.id)).sample).toMatchObject({
      status: "CANCELLED",
      cancelReason: "Machine replaced",
    });
  });
});
