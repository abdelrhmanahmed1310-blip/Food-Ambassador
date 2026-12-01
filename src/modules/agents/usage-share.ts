/**
 * How much of the organization's monthly limits one agent took (DECISIONS.md
 * ADR-200): its AI tokens against the AI token limit and the actions it
 * carried out by itself against the agent action limit. Pure; null when the
 * limit is unlimited (or zero, which allows nothing to share).
 */
export function shareOfLimit(used: number, limit: number | null): number | null {
  if (limit === null || limit <= 0) return null;
  return Math.round((used / limit) * 1000) / 10;
}

/** A share for display: under one tenth of a percent still shows that something was used. */
export function shareLabel(share: number | null, used: number): string | null {
  if (share === null) return null;
  if (used > 0 && share < 0.1) return "<0.1";
  return share.toFixed(1);
}
