import { describe, expect, it } from "vitest";
import { businessRuleViolation, conflict, forbidden } from "@/server/errors";
import { isRetryable, retryJobFor } from "./retry-rules";

describe("retrying a failed scheduled run (ADR-213)", () => {
  it("retries unexpected failures, not refusals a retry can't change", () => {
    expect(isRetryable(new Error("connection terminated"))).toBe(true);
    expect(isRetryable(conflict("write conflict"))).toBe(true);
    expect(isRetryable(forbidden())).toBe(false);
    expect(isRetryable(businessRuleViolation("AGENT_RUN_AS_NO_ACCESS", "no access"))).toBe(false);
  });

  it("makes one retry job an hour later, keyed to the failed run", () => {
    const now = new Date("2026-12-02T06:00:00Z");
    const payload = { organizationId: "o", agentId: "a", scope: { branchId: "b" } };
    const job = retryJobFor(
      payload,
      [
        { runId: "r1", status: "SUCCEEDED" },
        { runId: "r2", status: "FAILED", retryable: true },
      ],
      now,
    );
    expect(job).toEqual({
      payload: { ...payload, retry: true, failedAt: "2026-12-02T06:00:00.000Z" },
      runAt: new Date("2026-12-02T07:00:00Z"),
      dedupeKey: "agents.retry:r2",
    });
    // Not for a refusal, nor for a retry that failed again.
    expect(
      retryJobFor(payload, [{ runId: "r", status: "FAILED", retryable: false }], now),
    ).toBeNull();
    expect(
      retryJobFor(
        { ...payload, retry: true },
        [{ runId: "r", status: "FAILED", retryable: true }],
        now,
      ),
    ).toBeNull();
    expect(retryJobFor(payload, [], now)).toBeNull();
  });
});
