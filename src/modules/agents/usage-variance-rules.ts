import { Decimal } from "@/lib/decimal";

/**
 * The usage variance agent's judgement (DECISIONS.md ADR-271) on the usage
 * report's lines for one warehouse (ADR-269). Pure.
 */

export interface VarianceLine {
  sku: string;
  variancePercent: Decimal | null;
  /** Unexplained loss in money (count differences and adjustments). */
  unexplainedValue: Decimal;
  theoreticalValue: Decimal;
  counted: boolean;
}

/** Products listed in a finding or a follow-up. */
export const EXAMPLES = 5;

export function judgeWarehouse(
  lines: readonly VarianceLine[],
  s: { variancePercent: number; minValue: Decimal },
) {
  // Unexplained losses above the agent's percent and value, biggest first.
  const high = lines
    .filter(
      (l) =>
        l.variancePercent !== null &&
        l.variancePercent.gt(s.variancePercent) &&
        l.unexplainedValue.gt(0) &&
        l.unexplainedValue.gte(s.minValue),
    )
    .sort(
      (a, b) => b.unexplainedValue.comparedTo(a.unexplainedValue) || a.sku.localeCompare(b.sku),
    );
  // Used but never counted in the period, by what they should have used.
  const notCounted = lines
    .filter((l) => !l.counted && l.theoreticalValue.gt(0))
    .sort(
      (a, b) => b.theoreticalValue.comparedTo(a.theoreticalValue) || a.sku.localeCompare(b.sku),
    );
  // More found than expected: a missed receipt or a recipe that uses too much.
  const gains = lines
    .filter((l) => l.unexplainedValue.lt(0) && l.unexplainedValue.abs().gte(s.minValue))
    .sort(
      (a, b) => a.unexplainedValue.comparedTo(b.unexplainedValue) || a.sku.localeCompare(b.sku),
    );
  const loss = high.reduce((t, l) => t.plus(l.unexplainedValue), new Decimal(0));
  return { high, notCounted, gains, loss };
}

const list = (lines: readonly VarianceLine[]) =>
  lines
    .slice(0, EXAMPLES)
    .map((l) => l.sku)
    .join(", ");

/** The follow-up for a warehouse, in English and Arabic. */
export function varianceFollowUp(input: {
  warehouse: string;
  from: string;
  to: string;
  currency: string;
  high: readonly VarianceLine[];
  notCounted: readonly VarianceLine[];
  gains: readonly VarianceLine[];
  loss: Decimal;
}) {
  const { warehouse, from, to, currency } = input;
  const en: string[] = [];
  const ar: string[] = [];
  if (input.high.length) {
    en.push(
      `${input.high.length} product(s) at ${warehouse} lost ${input.loss.toFixed(2)} ${currency} without a reason between ${from} and ${to}: ${list(input.high)}. Recount them, check storage, portioning and recipes against what the kitchen does, and record any waste.`,
    );
    ar.push(
      `فقد ${input.high.length} منتجًا في ${warehouse} ما قيمته ${input.loss.toFixed(2)} ${currency} دون سبب بين ${from} و${to}: ${list(input.high)}. أعد جردها، وراجع التخزين والحصص والوصفات مقابل ما يفعله المطبخ، وسجّل أي هدر.`,
    );
  }
  if (input.notCounted.length) {
    en.push(
      `Count these at least once a week, they were used but not counted: ${list(input.notCounted)}.`,
    );
    ar.push(`اجرد هذه مرة في الأسبوع على الأقل، فقد استُهلكت دون جرد: ${list(input.notCounted)}.`);
  }
  if (input.gains.length) {
    en.push(
      `More was found than expected for ${list(input.gains)}: look for receipts not recorded or recipes that use too much.`,
    );
    ar.push(
      `وُجد أكثر من المتوقع من ${list(input.gains)}: ابحث عن استلامات غير مسجلة أو وصفات تستهلك أكثر من اللازم.`,
    );
  }
  return {
    title: {
      en: `Check stock use at ${warehouse} (${from} – ${to})`,
      ar: `مراجعة استهلاك المخزون في ${warehouse} (${from} – ${to})`,
    },
    body: { en: en.join(" "), ar: ar.join(" ") },
  };
}
