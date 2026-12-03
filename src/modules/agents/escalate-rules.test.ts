import { describe, expect, it } from "vitest";
import { escalationStage, expiryCutoff, waitingSince } from "./escalate-rules";

describe("escalationStage (ADR-217)", () => {
  const now = new Date("2027-03-04T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it("waits for the hours, then twice the hours", () => {
    expect(escalationStage(24, ago(23.9), now)).toBe(0);
    expect(escalationStage(24, ago(24), now)).toBe(1);
    expect(escalationStage(24, ago(47), now)).toBe(1);
    expect(escalationStage(24, ago(48), now)).toBe(2);
    expect(escalationStage(24, ago(500), now)).toBe(2);
  });

  it("never reminds when the hours are 0", () => {
    expect(escalationStage(0, ago(500), now)).toBe(0);
  });
});

describe("expiryCutoff (ADR-218)", () => {
  const now = new Date("2027-03-04T12:00:00Z");
  it("is the days before now, or none for 0", () => {
    expect(expiryCutoff(14, now)).toEqual(new Date("2027-02-18T12:00:00Z"));
    expect(expiryCutoff(0, now)).toBeNull();
  });
});

describe("waitingSince (ADR-221)", () => {
  const made = new Date("2027-03-01T08:00:00Z");
  it("is when it was made, or the end of a later snooze", () => {
    expect(waitingSince(made, null)).toEqual(made);
    expect(waitingSince(made, new Date("2027-03-04T08:00:00Z"))).toEqual(
      new Date("2027-03-04T08:00:00Z"),
    );
    expect(waitingSince(made, new Date("2027-02-01T08:00:00Z"))).toEqual(made);
  });
});
