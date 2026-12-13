/** One kind of problem in an import file: the column, the message and how often (ADR-242). */
export interface ImportProblemGroup {
  column: string;
  message: string;
  rows: number;
  firstRow: number;
  /** The most frequent values found in that column for this problem, most frequent first. */
  values: Array<{ value: string; count: number }>;
  allowed?: readonly string[];
}

interface ProblemLike {
  row: number;
  column: string;
  message: string;
  value?: string;
  allowed?: readonly string[];
}

/**
 * Group row problems by column and message so a file with the same mistake on
 * every row reads as one line ("type — 398 rows: Raw material") instead of
 * hundreds. Largest groups first; at most `maxValues` example values each.
 */
export function summarizeImportProblems(
  problems: readonly ProblemLike[],
  maxValues = 5,
): ImportProblemGroup[] {
  const groups = new Map<string, ImportProblemGroup & { counts: Map<string, number> }>();
  for (const p of problems) {
    const k = `${p.column}\u0000${p.message}`;
    let g = groups.get(k);
    if (!g) {
      g = {
        column: p.column,
        message: p.message,
        rows: 0,
        firstRow: p.row,
        values: [],
        allowed: p.allowed,
        counts: new Map(),
      };
      groups.set(k, g);
    }
    g.rows += 1;
    g.firstRow = Math.min(g.firstRow, p.row);
    if (p.value !== undefined) g.counts.set(p.value, (g.counts.get(p.value) ?? 0) + 1);
  }
  return [...groups.values()]
    .map(({ counts, ...g }) => ({
      ...g,
      values: [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, maxValues)
        .map(([value, count]) => ({ value, count })),
    }))
    .sort((a, b) => b.rows - a.rows || a.firstRow - b.firstRow);
}
