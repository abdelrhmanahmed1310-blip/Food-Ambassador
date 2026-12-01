import { describe, expect, it } from "vitest";
import { approvalPercent } from "./performance-rules";

describe("approvalPercent (ADR-170)", () => {
  it("is approved over decided, whole percent, empty when nothing was decided", () => {
    expect(approvalPercent(0, 0)).toBeNull();
    expect(approvalPercent(2, 1)).toBe(67);
    expect(approvalPercent(0, 3)).toBe(0);
  });
});
