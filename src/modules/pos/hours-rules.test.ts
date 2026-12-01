import { describe, expect, it } from "vitest";
import { onSaleAt, sellingHours } from "./hours-rules";

describe("selling hours (ADR-204)", () => {
  it("limits only categories that ask for it and have hours", () => {
    expect(sellingHours({ sellInHoursOnly: false, boardFrom: "06:00", boardTo: "11:00" })).toBe(
      null,
    );
    expect(sellingHours({ sellInHoursOnly: true, boardFrom: null, boardTo: null })).toBe(null);
    expect(sellingHours({ sellInHoursOnly: true, boardFrom: "06:00", boardTo: "11:00" })).toEqual({
      from: "06:00",
      to: "11:00",
    });
  });

  it("sells from the start up to, not including, the end", () => {
    const breakfast = { from: "06:00", to: "11:00" };
    expect(onSaleAt(breakfast, "05:59")).toBe(false);
    expect(onSaleAt(breakfast, "06:00")).toBe(true);
    expect(onSaleAt(breakfast, "10:59")).toBe(true);
    expect(onSaleAt(breakfast, "11:00")).toBe(false);
  });

  it("runs past midnight when the end is before the start", () => {
    const late = { from: "22:00", to: "02:00" };
    expect(onSaleAt(late, "23:30")).toBe(true);
    expect(onSaleAt(late, "01:59")).toBe(true);
    expect(onSaleAt(late, "02:00")).toBe(false);
    expect(onSaleAt(late, "12:00")).toBe(false);
  });

  it("sells all day without hours", () => {
    expect(onSaleAt(null, "03:00")).toBe(true);
    expect(onSaleAt(undefined, "03:00")).toBe(true);
  });
});
