import { describe, expect, it } from "vitest";
import { classifyAuthRequest } from "./security-rules";

/** Which auth requests become security events (ADR-328). */

describe("security events (ADR-328)", () => {
  const ok = { failed: false, newSession: true };
  const fail = { failed: true, newSession: false };
  it("records sign-ins only once the session exists", () => {
    expect(classifyAuthRequest("/sign-in/email", ok)).toBe("SIGN_IN");
    expect(classifyAuthRequest("/sign-in/email", { failed: false, newSession: false })).toBeNull();
    expect(classifyAuthRequest("/two-factor/verify-totp", ok)).toBe("SIGN_IN");
    expect(classifyAuthRequest("/sign-in/email", fail)).toBe("SIGN_IN_FAILED");
    expect(classifyAuthRequest("/two-factor/verify-backup-code", fail)).toBe("TWO_FACTOR_FAILED");
  });
  it("records account changes that succeed, and nothing else", () => {
    expect(classifyAuthRequest("/two-factor/disable", ok)).toBe("TWO_FACTOR_DISABLED");
    expect(classifyAuthRequest("/change-password", ok)).toBe("PASSWORD_CHANGED");
    expect(classifyAuthRequest("/change-password", fail)).toBeNull();
    expect(classifyAuthRequest("/get-session", ok)).toBeNull();
  });
});
