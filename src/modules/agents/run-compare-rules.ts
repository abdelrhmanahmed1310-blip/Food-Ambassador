/**
 * What changed between two runs of the same agent (DECISIONS.md ADR-260).
 * A finding is the same one when its code, branch and link match; the
 * figures in it may differ. Repeated identical keys are matched one for one.
 */
export interface ComparableFinding {
  code: string;
  link?: string;
  branchId?: string;
}

export const findingKey = (f: ComparableFinding) => `${f.code}|${f.branchId ?? ""}|${f.link ?? ""}`;

export function compareFindings<C extends ComparableFinding, P extends ComparableFinding>(
  current: readonly C[],
  previous: readonly P[],
) {
  const left = new Map<string, P[]>();
  for (const p of previous) {
    const k = findingKey(p);
    left.set(k, [...(left.get(k) ?? []), p]);
  }
  const added: C[] = [];
  const still: C[] = [];
  for (const c of current) {
    const same = left.get(findingKey(c));
    if (same?.length) {
      same.shift();
      still.push(c);
    } else added.push(c);
  }
  const resolved = [...left.values()].flat();
  return { added, still, resolved };
}
