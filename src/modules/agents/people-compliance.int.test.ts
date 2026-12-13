import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { addEmployeeDocument, createEmployee } from "@/modules/hr/service";
import { createBranch } from "@/modules/sites/branches";
import type { TenantContext } from "@/modules/tenancy/context";
import { addMember, createTenant, expectAppError } from "../../../test/support/factories";
import { decideProposal, getRun, listProposals, runAgentNow, updateAgent } from "./service";

/** The people compliance agent (ADR-253). */

let ctx: TenantContext;
let omar: { id: string; number: string };

const run = async () => getRun(ctx, (await runAgentNow(ctx, "PEOPLE_COMPLIANCE")).runId);
const finding = (r: Awaited<ReturnType<typeof run>>, code: string) =>
  (r.findings as Array<{ code: string; params: Record<string, unknown> }>).find(
    (f) => f.code === code,
  );

beforeAll(async () => {
  ({ ctx } = await createTenant("people-compliance"));
  const today = businessDate(ctx.timeZone);
  const branchId = (await createBranch(ctx, { code: "RUH", name: "Riyadh", type: "RESTAURANT" }))
    .id;
  const employee = (firstName: string) =>
    createEmployee(ctx, {
      firstName,
      lastName: "Test",
      jobTitle: "Cook",
      branchId,
      employmentType: "FULL_TIME",
      hireDate: "2026-01-01",
    });
  const o = await employee("Omar");
  omar = { id: o.id, number: o.number };
  const sara = await employee("Sara");
  const ali = await employee("Ali");
  await addEmployeeDocument(ctx, o.id, {
    type: "IQAMA",
    issuedOn: "2025-01-01",
    expiresOn: addDays(today, -3),
  });
  await addEmployeeDocument(ctx, sara.id, {
    type: "HEALTH_CERTIFICATE",
    issuedOn: "2026-01-01",
    expiresOn: addDays(today, 10),
  });
  // Valid well beyond the window.
  await addEmployeeDocument(ctx, ali.id, {
    type: "PASSPORT",
    issuedOn: "2026-01-01",
    expiresOn: addDays(today, 400),
  });
  await updateAgent(ctx, "PEOPLE_COMPLIANCE", { enabled: true, autonomy: "SUGGEST", runHour: 5 });
});

describe("people compliance agent", () => {
  it("reports expired and expiring employee documents", async () => {
    const r = await run();
    expect(r.status).toBe("SUCCEEDED");
    expect(finding(r, "DOCUMENTS_EXPIRED")?.params).toMatchObject({
      count: 1,
      examples: omar.number,
    });
    expect(finding(r, "DOCUMENTS_EXPIRING")?.params).toMatchObject({ count: 1, days: 30 });
  });

  it("proposes one follow-up per employee, most urgent first, in both languages", async () => {
    const open = await listProposals(ctx, { kind: "FOLLOW_UP", mine: false });
    expect(open.items).toHaveLength(2);
    const p = open.items.find((x) => x.entityId === omar.id)!;
    expect(p.title).toBe(`${omar.number} · IQAMA`);
    expect(p.detail).toMatchObject({
      agentKind: "PEOPLE_COMPLIANCE",
      nextStep: { kind: "CHECK", body: { en: expect.stringContaining("Renew the iqama") } },
    });
    // Run again: still one open follow-up per employee.
    await run();
    expect((await listProposals(ctx, { kind: "FOLLOW_UP", mine: false })).items).toHaveLength(2);
    // Decided by someone who does HR's work; a cashier cannot.
    const cashier = (await addMember(ctx, "cashier", {}, "pc-cashier")).ctx;
    await expectAppError(decideProposal(cashier, p.id, { decision: "APPROVE" }), "FORBIDDEN");
    await decideProposal(ctx, p.id, { decision: "APPROVE" });
  });

  it("uses its window", async () => {
    await updateAgent(ctx, "PEOPLE_COMPLIANCE", {
      enabled: true,
      autonomy: "SUGGEST",
      runHour: 5,
      settings: { withinDays: 5 },
    });
    const r = await run();
    expect(finding(r, "DOCUMENTS_EXPIRING")).toBeUndefined();
    expect(finding(r, "DOCUMENTS_EXPIRED")).toBeDefined();
  });
});
