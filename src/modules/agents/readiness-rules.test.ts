import { describe, expect, it } from "vitest";
import { isReady, readinessChecks, type ReadinessFacts } from "./readiness-rules";
import { AGENT_KINDS } from "./rules";

const none: ReadinessFacts = {
  enabled: false,
  canRun: true,
  assistantReady: false,
  counts: {
    reorderRules: 0,
    pricedSupplierItems: 0,
    productsWithTwoSuppliers: 0,
    registers: 0,
    purchaseOrders: 0,
    checkpoints: 0,
    lotsWithExpiry: 0,
    activeRecipes: 0,
    recipesWithTarget: 0,
    publishedShifts: 0,
    salaries: 0,
    consentedCustomers: 0,
    payouts: 0,
    approvedLabels: 0,
    products: 0,
    employees: 0,
    employeeDocuments: 0,
    utilityExpenses: 0,
    meterReadings: 0,
    postedCounts: 0,
  },
  settings: { labourTargets: false, winBackMessage: false, agreedCommission: false },
};

const keys = (f: ReadinessFacts, kind: (typeof AGENT_KINDS)[number]) =>
  readinessChecks(kind, f).map(
    (c) => `${c.key}:${c.ok ? "ok" : c.required ? "missing" : "optional"}`,
  );

describe("agent readiness rules (ADR-243)", () => {
  it("starts with access and ends with the optional assistant for every agent", () => {
    for (const kind of AGENT_KINDS) {
      const checks = readinessChecks(kind, none);
      expect(checks[0]!.key).toBe("ACCESS");
      expect(checks.at(-1)).toMatchObject({ key: "ASSISTANT", required: false });
      // The go-live agent needs no data: it reports what is missing (ADR-283).
      if (kind === "GO_LIVE") expect(checks).toHaveLength(2);
      else expect(checks.length).toBeGreaterThan(2);
    }
  });

  it("is not ready without the data an agent judges from", () => {
    expect(keys(none, "REPLENISHMENT")).toEqual([
      "ACCESS:ok",
      "REORDER_LEVELS:missing",
      "SUPPLIER_PRICES:missing",
      "ASSISTANT:optional",
    ]);
    expect(isReady(readinessChecks("REPLENISHMENT", none))).toBe(false);
  });

  it("is ready once required checks pass, whatever the optional ones say", () => {
    const f = { ...none, counts: { ...none.counts, payouts: 3 } };
    const checks = readinessChecks("DELIVERY_PAYOUTS", f);
    expect(checks.find((c) => c.key === "PAYOUT_STATEMENTS")).toMatchObject({ ok: true, count: 3 });
    expect(checks.find((c) => c.key === "AGREED_COMMISSION")).toMatchObject({
      ok: false,
      required: false,
    });
    expect(isReady(checks)).toBe(true);
  });

  it("reads settings for labour targets and the win-back message", () => {
    const counts = { ...none.counts, publishedShifts: 2, salaries: 5, consentedCustomers: 9 };
    expect(isReady(readinessChecks("LABOUR_SALES", { ...none, counts }))).toBe(false);
    expect(
      isReady(
        readinessChecks("LABOUR_SALES", {
          ...none,
          counts,
          settings: { ...none.settings, labourTargets: true },
        }),
      ),
    ).toBe(true);
    expect(keys({ ...none, counts }, "WIN_BACK")).toContain("WIN_BACK_MESSAGE:missing");
  });

  it("is never ready without access, and points an off agent to members", () => {
    const f = { ...none, canRun: false, counts: { ...none.counts, registers: 1 } };
    const checks = readinessChecks("DAILY_CLOSE", f);
    expect(checks[0]).toMatchObject({ key: "ACCESS", ok: false, link: "settings/members" });
    expect(isReady(checks)).toBe(false);
    expect(readinessChecks("DAILY_CLOSE", { ...f, enabled: true })[0]!.link).toBe("agents");
  });
});
