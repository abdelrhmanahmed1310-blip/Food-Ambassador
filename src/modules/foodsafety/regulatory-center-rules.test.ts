import { describe, expect, it } from "vitest";
import { coverage, findGaps, matches, scopeOf, type LibraryRow } from "./regulatory-center-rules";

/** Regulatory Intelligence Center rules (ADR-317). */

const row = (over: Partial<LibraryRow>): LibraryRow => ({
  id: "r1",
  code: "SA-1",
  jurisdiction: "SA",
  category: "LABELLING",
  title: "Labels",
  state: "VERIFIED",
  links: 1,
  ...over,
});

describe("regulatory center rules (ADR-317)", () => {
  it("takes the scope from the business's countries, with GCC for a member state", () => {
    expect(scopeOf(["sa", "EG", null, "SA"])).toEqual(["EG", "SA", "GCC"]);
    expect(scopeOf(["EG"])).toEqual(["EG"]);
    expect(scopeOf([])).toEqual([]);
  });

  it("lists gaps most serious first, and only from the library", () => {
    const rows = [
      row({ id: "a", code: "SA-A", links: 0 }),
      row({ id: "b", code: "SA-B", state: "REVIEW_DUE" }),
      row({ id: "c", code: "SA-C", state: "DRAFT", links: 0 }),
      row({ id: "d", code: "SA-D" }),
      row({ id: "e", code: "SA-E", state: "RETIRED", links: 0 }),
    ];
    const gaps = findGaps(["SA", "EG"], rows, new Map([["d", 2]]));
    expect(gaps.map((g) => [g.gap, g.jurisdiction, g.requirement?.code ?? null])).toEqual([
      ["JURISDICTION_EMPTY", "EG", null],
      ["LABEL_CHECKS_FAILING", "SA", "SA-D"],
      ["NO_CONTROL", "SA", "SA-A"],
      ["REVIEW_DUE", "SA", "SA-B"],
      ["NOT_VERIFIED", "SA", "SA-C"],
    ]);
    expect(gaps[1].count).toBe(2);
  });

  it("counts coverage per jurisdiction, including ones outside the scope", () => {
    const c = coverage(["SA"], [row({}), row({ id: "x", jurisdiction: "CODEX", state: "DRAFT" })]);
    expect(c).toEqual([
      { jurisdiction: "CODEX", inScope: false, verified: 0, reviewDue: 0, drafts: 1 },
      { jurisdiction: "SA", inScope: true, verified: 1, reviewDue: 0, drafts: 0 },
    ]);
  });

  it("searches what a requirement says and where it comes from", () => {
    const r = {
      code: "SA-1",
      title: "Labels",
      requirementText: "Arabic name on every label",
      authority: "Example Authority",
      sourceTitle: "Labelling rule",
      sourceReference: "Art. 4",
      limitations: "Not for bulk ingredients",
    };
    expect(matches(r, "arabic")).toBe(true);
    expect(matches(r, "bulk")).toBe(true);
    expect(matches(r, "art. 4")).toBe(true);
    expect(matches(r, "allergen")).toBe(false);
    expect(matches(r, "")).toBe(true);
  });
});
