import { describe, expect, it } from "vitest";
import { findingForNo, questionSchema, scoreAudit, templateSchema } from "./audit-score-rules";

const a = (section: string, weight: number, answer: "YES" | "NO" | "NA", critical = false) => ({
  section,
  weight,
  answer,
  critical,
});

describe("audit scoring (ADR-307)", () => {
  it("weights yes over yes and no; N/A counts for neither", () => {
    const r = scoreAudit(
      [
        a("Hygiene", 3, "YES"),
        a("Hygiene", 1, "NO"),
        a("Storage", 2, "YES"),
        a("Storage", 5, "NA"),
      ],
      "80",
    );
    expect(r.score).toBe("83.33");
    expect(r.passed).toBe(true);
    expect(r.knockedOut).toBe(false);
    expect(r.sections).toEqual([
      { section: "Hygiene", score: "75.00", no: 1 },
      { section: "Storage", score: "100.00", no: 0 },
    ]);
  });

  it("a failed knock-out question fails the audit whatever the score", () => {
    const r = scoreAudit([a("Hygiene", 10, "YES"), a("Pests", 1, "NO", true)], "50");
    expect(r.score).toBe("90.91");
    expect(r).toMatchObject({ knockedOut: true, passed: false });
  });

  it("below the pass mark fails; nothing scorable is no result", () => {
    expect(scoreAudit([a("X", 1, "YES"), a("X", 1, "NO")], "80").passed).toBe(false);
    expect(scoreAudit([a("X", 1, "NA")], "80")).toMatchObject({ score: null, passed: null });
    expect(scoreAudit([a("X", 1, "YES"), a("X", 1, "NO")], "50").passed).toBe(true);
  });

  it("turns a no into a finding, and checks templates and questions", () => {
    expect(findingForNo(true)).toBe("CRITICAL");
    expect(findingForNo(false)).toBe("MINOR");
    expect(
      templateSchema.safeParse({ code: "hyg-1", name: "Hygiene", passMark: "85" }).success,
    ).toBe(true);
    expect(templateSchema.safeParse({ code: "H", name: "H", passMark: "120" }).success).toBe(false);
    expect(
      questionSchema.parse({ section: "A", text: "B", weight: "3", critical: "on" }),
    ).toMatchObject({
      weight: 3,
      critical: true,
    });
    expect(questionSchema.safeParse({ section: "A", text: "B", weight: "11" }).success).toBe(false);
  });
});
