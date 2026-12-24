import { describe, expect, it } from "vitest";
import { judgeResult, resultSchema, sampleOverdue } from "./lab-rules";

describe("lab results (ADR-309)", () => {
  it("compares a number with the limits entered", () => {
    expect(judgeResult({ value: "2.4", specMax: "10", labOutcome: "NOT_STATED" })).toEqual({
      outcome: "PASS",
      source: "CALCULATED",
    });
    expect(judgeResult({ value: "12", specMax: "10", labOutcome: "PASS" })).toEqual({
      outcome: "FAIL",
      source: "CALCULATED",
    });
    expect(
      judgeResult({ value: "6.4", specMin: "6.5", specMax: "8.5", labOutcome: "NOT_STATED" })
        .outcome,
    ).toBe("FAIL");
    expect(judgeResult({ value: "10", specMax: "10", labOutcome: "NOT_STATED" }).outcome).toBe(
      "PASS",
    );
  });

  it("otherwise takes the laboratory's own verdict, never a guess", () => {
    expect(judgeResult({ labOutcome: "FAIL" })).toEqual({ outcome: "FAIL", source: "LAB" });
    expect(judgeResult({ value: "3", labOutcome: "NOT_STATED" })).toEqual({
      outcome: "NOT_STATED",
      source: "LAB",
    });
  });

  it("checks a result and flags overdue samples", () => {
    const ok = resultSchema.parse({ parameter: "Salmonella", resultText: "Not detected" });
    expect(ok.labOutcome).toBe("NOT_STATED");
    expect(resultSchema.safeParse({ parameter: "pH", resultText: "7", value: "abc" }).success).toBe(
      false,
    );
    expect(
      resultSchema.safeParse({ parameter: "pH", resultText: "7", specMin: "9", specMax: "8" })
        .success,
    ).toBe(false);
    expect(sampleOverdue("PLANNED", "2026-12-01", "2026-12-24")).toBe(true);
    expect(sampleOverdue("SENT", "2026-12-01", "2026-12-24")).toBe(false);
  });
});
