import { describe, expect, it } from "vitest";
import { shareLabel, shareOfLimit } from "./usage-share";

describe("share of the monthly limits per agent (ADR-200)", () => {
  it("is a percent to one decimal, none without a limit", () => {
    expect(shareOfLimit(250, 1000)).toBe(25);
    expect(shareOfLimit(1, 3)).toBe(33.3);
    expect(shareOfLimit(5, null)).toBeNull();
    expect(shareOfLimit(5, 0)).toBeNull();
    // Over the limit shows as more than 100.
    expect(shareOfLimit(1200, 1000)).toBe(120);
  });
  it("shows a tiny use as under 0.1 rather than zero", () => {
    expect(shareLabel(shareOfLimit(1, 1_000_000), 1)).toBe("<0.1");
    expect(shareLabel(shareOfLimit(0, 1_000_000), 0)).toBe("0.0");
    expect(shareLabel(null, 5)).toBeNull();
  });
});
