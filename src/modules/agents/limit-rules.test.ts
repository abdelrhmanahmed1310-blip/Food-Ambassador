import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import { MIN_APPROVED, risePercent, suggestLimit } from "./limit-rules";

/** Limits suggested from approval history (ADR-176). */

const ok = (v: string) => ({ value: new Decimal(v), approved: true, wrongAmount: false });
const wrong = (v: string) => ({ value: new Decimal(v), approved: false, wrongAmount: true });
const notNeeded = (v: string) => ({ value: new Decimal(v), approved: false, wrongAmount: false });
const many = (n: number, v: string) => Array.from({ length: n }, () => ok(v));

describe("suggestLimit", () => {
  it("needs enough approvals", () => {
    expect(suggestLimit(many(MIN_APPROVED - 1, "100"))).toBeNull();
    expect(suggestLimit(many(MIN_APPROVED, "100"))?.limit.toString()).toBe("100");
  });
  it("is the highest approval below the lowest wrong-amount rejection", () => {
    const r = suggestLimit([
      ...many(8, "300"),
      ok("900"),
      ok("1500"),
      wrong("1200"),
      wrong("2000"),
    ]);
    expect([
      r?.limit.toString(),
      r?.highestApproved.toString(),
      r?.lowestWrongAmount?.toString(),
    ]).toEqual(["900", "1500", "1200"]);
    expect(r?.approved).toBe(10);
  });
  it("ignores rejections that say nothing about size", () => {
    expect(suggestLimit([...many(10, "400"), notNeeded("50")])?.limit.toString()).toBe("400");
  });
  it("suggests nothing when every approval is at or above a wrong-amount rejection", () => {
    expect(suggestLimit([...many(10, "500"), wrong("100")])).toBeNull();
  });
});

describe("risePercent", () => {
  it("is the rise over the old price", () => {
    expect(risePercent("25", "26")?.toString()).toBe("4");
    expect(risePercent("25", "25")).toBeNull();
    expect(risePercent("0", "5")).toBeNull();
  });
});
