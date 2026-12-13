import { describe, expect, it } from "vitest";
import { docState, followUpText, urgency } from "./people-compliance-rules";

describe("people compliance rules (ADR-253)", () => {
  it("reads a document's state against a window", () => {
    expect(docState(null, "2026-12-14", 30)).toBeNull();
    expect(docState("2026-12-13", "2026-12-14", 30)).toBe("EXPIRED");
    expect(docState("2026-12-14", "2026-12-14", 30)).toBe("EXPIRING");
    expect(docState("2027-01-13", "2026-12-14", 30)).toBe("EXPIRING");
    expect(docState("2027-01-14", "2026-12-14", 30)).toBeNull();
  });

  it("writes the follow-up in English and Arabic without names", () => {
    const text = followUpText({
      employeeId: "e1",
      number: "EMP-7",
      documents: [{ type: "IQAMA", state: "EXPIRED", expiresOn: "2026-12-01" }],
      trainings: [{ course: "FOOD-HYG", state: "OVERDUE", on: "2026-11-30" }],
    });
    expect(text.title).toEqual({ en: "Keep EMP-7's papers current", ar: "تحديث مستندات EMP-7" });
    expect(text.body.en).toBe(
      "Renew the iqama (expired 2026-12-01). Book the required training FOOD-HYG (due 2026-11-30).",
    );
    expect(text.body.ar).toContain("جدّد الإقامة");
  });

  it("puts anything expired or overdue first", () => {
    const soon = { employeeId: "a", number: "A", trainings: [] };
    expect(
      urgency({
        ...soon,
        documents: [{ type: "PASSPORT", state: "EXPIRING", expiresOn: "2026-12-20" }],
      }),
    ).toEqual([1, "2026-12-20"]);
    expect(
      urgency({
        ...soon,
        documents: [{ type: "PASSPORT", state: "EXPIRED", expiresOn: "2026-12-01" }],
      }),
    ).toEqual([0, "2026-12-01"]);
  });
});
