import { describe, expect, it } from "vitest";
import { requirementSchema, verificationState } from "./requirement-rules";

const ok = {
  code: "sa-lab-01",
  jurisdiction: "sa",
  authority: "Example Food Authority",
  category: "LABELLING",
  title: "Bilingual labels",
  requirementText: "Labels must carry the listed details in Arabic.",
  sourceTitle: "Example labelling regulation",
  sourceReference: "Art. 4.1",
};

describe("regulatory requirements (ADR-310)", () => {
  it("needs a jurisdiction, an authority and a source", () => {
    expect(requirementSchema.parse(ok)).toMatchObject({ code: "SA-LAB-01", jurisdiction: "SA" });
    expect(requirementSchema.safeParse({ ...ok, jurisdiction: "GCC" }).success).toBe(true);
    expect(requirementSchema.safeParse({ ...ok, jurisdiction: "Saudi" }).success).toBe(false);
    expect(requirementSchema.safeParse({ ...ok, sourceReference: " " }).success).toBe(false);
    expect(requirementSchema.safeParse({ ...ok, sourceUrl: "http://x.example" }).success).toBe(
      false,
    );
    expect(requirementSchema.safeParse({ ...ok, sourceUrl: "https://x.example/a" }).success).toBe(
      true,
    );
  });

  it("is verified only until its review date, never when draft or retired", () => {
    expect(verificationState("DRAFT", null, "2026-12-24")).toBe("DRAFT");
    expect(verificationState("VERIFIED", "2027-06-01", "2026-12-24")).toBe("VERIFIED");
    expect(verificationState("VERIFIED", "2026-12-01", "2026-12-24")).toBe("REVIEW_DUE");
    expect(verificationState("RETIRED", "2027-06-01", "2026-12-24")).toBe("RETIRED");
  });
});
