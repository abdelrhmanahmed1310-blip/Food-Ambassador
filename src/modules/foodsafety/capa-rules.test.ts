import { describe, expect, it } from "vitest";
import { canCheckEffectiveness, closureBlockers, rcaDetail, rcaSchema } from "./capa-rules";

const p1 = {
  severity: "CRITICAL" as const,
  containment: "Product held",
  rootCause: "Door closer broken",
  effectivenessResult: "EFFECTIVE",
  actions: [
    { status: "VERIFIED", kind: "CORRECTIVE" },
    { status: "VERIFIED", kind: "PREVENTIVE" },
  ],
};

describe("CAPA record (ADR-302)", () => {
  it("lets a complete P1 close, and names what a P1 still lacks", () => {
    expect(closureBlockers(p1)).toEqual([]);
    expect(
      closureBlockers({
        ...p1,
        containment: null,
        rootCause: null,
        effectivenessResult: "NOT_EFFECTIVE",
        actions: [{ status: "VERIFIED", kind: "CORRECTIVE" }],
      }),
    ).toEqual([
      "NO_CONTAINMENT",
      "NO_ROOT_CAUSE",
      "NO_PREVENTIVE_ACTION",
      "EFFECTIVENESS_NOT_CONFIRMED",
    ]);
    expect(closureBlockers({ ...p1, actions: [] })).toContain("NO_ACTIONS_VERIFIED");
  });

  it("asks only for verified actions below P1, as before", () => {
    const p2 = {
      ...p1,
      severity: "HIGH" as const,
      containment: null,
      rootCause: null,
      effectivenessResult: null,
    };
    expect(closureBlockers({ ...p2, actions: [] })).toEqual([]);
    expect(closureBlockers({ ...p2, actions: [{ status: "DONE", kind: "CORRECTIVE" }] })).toEqual([
      "ACTIONS_NOT_VERIFIED",
    ]);
  });

  it("checks effectiveness only once every action is verified", () => {
    expect(canCheckEffectiveness([])).toBe(false);
    expect(canCheckEffectiveness([{ status: "DONE", kind: "CORRECTIVE" }])).toBe(false);
    expect(canCheckEffectiveness(p1.actions)).toBe(true);
  });

  it("shapes the analysis by its method", () => {
    const five = rcaSchema.parse({
      method: "FIVE_WHYS",
      rootCause: "Closer broken",
      whys: ["Warm", "", "Door open"],
    });
    expect(rcaDetail(five)).toEqual({ whys: ["Warm", "Door open"] });
    expect(
      rcaSchema.safeParse({ method: "FIVE_WHYS", rootCause: "x", whys: ["", ""] }).success,
    ).toBe(false);
    const fish = rcaSchema.parse({
      method: "FISHBONE",
      rootCause: "x",
      causes: { PEOPLE: "Untrained", METHOD: "" },
    });
    expect(rcaDetail(fish)).toEqual({ causes: { PEOPLE: "Untrained" } });
    expect(rcaSchema.safeParse({ method: "FMEA", rootCause: "x", notes: "" }).success).toBe(false);
    expect(rcaSchema.safeParse({ method: "GUESS", rootCause: "x" }).success).toBe(false);
  });
});
