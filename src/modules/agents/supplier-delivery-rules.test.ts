import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/decimal";
import {
  daysBetween,
  deliveryFollowUp,
  judgeSupplier,
  leadTimeChange,
  measuredLeadDays,
} from "./supplier-delivery-rules";

/** Rules of the supplier delivery agent (ADR-286). */

const limits = { minReceipts: 3, onTimePercent: 90, fillPercent: 95, rejectPercent: 5 };
const d = (n: number | string) => new Decimal(n);
const receipt = (receivedOn: string, expectedOn: string | null, accepted = 10, rejected = 0) => ({
  receivedOn,
  expectedOn,
  receivedBase: d(accepted + rejected),
  acceptedBase: d(accepted),
  rejectedBase: d(rejected),
  priceVariance: d(0),
});

describe("supplier delivery rules (ADR-286)", () => {
  it("reports late, short and rejected deliveries beyond the limits", () => {
    const j = judgeSupplier(
      {
        receipts: [
          receipt("2026-12-03", "2026-12-01", 8, 2),
          receipt("2026-12-06", "2026-12-05"),
          receipt("2026-12-08", "2026-12-08"),
        ],
        finishedOrders: [{ orderedBase: d(10), acceptedBase: d(5) }],
        overdue: [],
      },
      limits,
    );
    expect(j).toMatchObject({ late: true, short: true, rejects: true, flagged: true });
    expect(j.onTime!.toString()).toBe("33");
    expect(j.fill!.toString()).toBe("50");
    expect(j.rejected!.toString()).toBe("7");
    // Two days, then one: two on average, rounded up.
    expect(j.avgDaysLate).toBe(2);
    const text = deliveryFollowUp("Mill Co", j, 30);
    expect(text.en).toContain("order 2 day(s) earlier");
    expect(text.ar).toContain("Mill Co");
  });

  it("judges rates only from enough deliveries, but always reports overdue orders", () => {
    const j = judgeSupplier(
      {
        receipts: [receipt("2026-12-09", "2026-12-01")],
        finishedOrders: [],
        overdue: [{ number: "PO-7", expectedOn: "2026-12-02" }],
      },
      limits,
    );
    expect(j).toMatchObject({ late: false, short: false, rejects: false, flagged: true });
    expect(deliveryFollowUp("Slow", j, 30).en).toContain("PO-7 (2026-12-02)");
    const good = judgeSupplier(
      {
        receipts: [1, 2, 3].map((n) => receipt(`2026-12-0${n}`, `2026-12-0${n}`)),
        finishedOrders: [{ orderedBase: d(30), acceptedBase: d(30) }],
        overdue: [],
      },
      limits,
    );
    expect(good.flagged).toBe(false);
    expect(daysBetween("2026-11-30", "2026-12-02")).toBe(2);
  });

  it("measures the lead time as the middle delivery, and proposes it when off (ADR-291)", () => {
    expect(measuredLeadDays([2, 9, 3], 3)).toBe(3);
    expect(measuredLeadDays([2, 3, 4, 7], 3)).toBe(4);
    expect(measuredLeadDays([2, 3], 3)).toBeNull();
    expect(leadTimeChange(null, 3, 1)).toBe(3);
    expect(leadTimeChange(3, 3, 1)).toBeNull();
    expect(leadTimeChange(1, 3, 2)).toBe(3);
    expect(leadTimeChange(2, 3, 2)).toBeNull();
    expect(leadTimeChange(null, 3, 0)).toBeNull();
  });
});
