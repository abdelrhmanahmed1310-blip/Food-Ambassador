import { describe, expect, it } from "vitest";
import { holderMatches, intakeWarnings, parseIntake, proposedNote } from "./intake-rules";

const f = (value: unknown, confidence = "HIGH") => ({ value, confidence });
const base = {
  documentType: f("FOOD_SAFETY_CERTIFICATE"),
  title: f(null),
  number: f("FS-1"),
  issuer: f(null),
  holderName: f("Green Farm"),
  issuedOn: f("2026-01-01"),
  expiresOn: f("2027-01-01"),
  scope: f(null),
  labTests: [],
};

describe("supplier document intake rules (ADR-305)", () => {
  it("checks the reply: bad dates are missing, unknown types OTHER, bad confidence LOW", () => {
    const r = parseIntake(
      JSON.stringify({
        ...base,
        documentType: f("PASSPORT"),
        issuedOn: f("31/12/2026"),
        number: f("  ", "SURE"),
      }),
    )!;
    expect(r.documentType.value).toBe("OTHER");
    expect(r.issuedOn.value).toBeNull();
    expect(r.number).toEqual({ value: null, confidence: "LOW" });
    expect(parseIntake("nope")).toBeNull();
  });

  it("matches the holder by name words, ignoring legal forms and case", () => {
    expect(holderMatches("GREEN FARM TRADING CO.", ["Green Farm"])).toBe(true);
    expect(holderMatches("Blue Sea LLC", ["Green Farm", null])).toBe(false);
    expect(holderMatches(null, ["Green Farm"])).toBeNull();
    expect(holderMatches("مزرعة الخضراء", ["Green Farm", "مزرعة الخضراء"])).toBe(true);
  });

  it("warns about what to look at before confirming", () => {
    const today = "2026-12-23";
    expect(intakeWarnings(parseIntake(JSON.stringify(base))!, ["Green Farm"], today)).toEqual([]);
    const bad = parseIntake(
      JSON.stringify({
        ...base,
        expiresOn: f(null),
        number: f(null),
        issuedOn: f("2026-01-01", "LOW"),
      }),
    )!;
    expect(intakeWarnings(bad, ["Green Farm"], today)).toEqual([
      "NO_EXPIRY",
      "NO_NUMBER",
      "LOW_CONFIDENCE",
    ]);
    const old = parseIntake(JSON.stringify({ ...base, expiresOn: f("2026-01-01") }))!;
    expect(intakeWarnings(old, ["Green Farm"], today)).toEqual(["EXPIRED"]);
  });

  it("proposes a note with the issuer, scope and lab results as printed", () => {
    const r = parseIntake(
      JSON.stringify({
        ...base,
        issuer: f("Lab A"),
        labTests: [
          { parameter: "Lead", result: "0.02", unit: "mg/kg", limit: null, outcome: null },
        ],
      }),
    )!;
    expect(proposedNote(r)).toBe("Issuer: Lab A; Lead: 0.02 mg/kg");
  });
});
