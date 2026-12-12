import "server-only";
import { getTranslations } from "next-intl/server";
import { summarizeImportProblems } from "@/lib/import-summary";
import type { RowError } from "@/modules/inventory/csv";

type Translator = Awaited<ReturnType<typeof getTranslations>>;

/** Translate a message key from validation.*, rules.* or errors.*; the key itself when none fits. */
function translator(t: Translator) {
  return (message: string, value = "", allowed: readonly string[] = []) => {
    const key = [`validation.${message}`, `rules.${message}`, `errors.${message}`].find((k) =>
      t.has(k),
    );
    if (!key) return message;
    try {
      return t(key, {
        min: 10,
        available: "?",
        requested: "?",
        value,
        allowed: allowed.join(", "),
      });
    } catch {
      return message;
    }
  };
}

/** Row errors carry message keys from validation.*, rules.* or errors.*. */
export async function translateRowErrors(errors: RowError[]) {
  const translate = translator(await getTranslations());
  return errors.slice(0, 200).map((e) => ({
    row: e.row,
    column: e.column,
    message: translate(e.message, e.value, e.allowed),
  }));
}

/**
 * The same problems grouped by column and kind (ADR-242): one line per kind
 * with how many rows have it, the values found and what is allowed. A
 * `<key>Summary` message, when there is one, words the group without a
 * single value; otherwise the row message of the most frequent value is used.
 */
export async function summarizeRowErrors(errors: RowError[]) {
  const t = await getTranslations();
  const translate = translator(t);
  return summarizeImportProblems(errors).map((g) => {
    const summaryKey = `${g.message}Summary`;
    const message = t.has(`validation.${summaryKey}`)
      ? translate(summaryKey, "", g.allowed)
      : translate(g.message, g.values[0]?.value, g.allowed);
    return {
      column: g.column,
      rows: g.rows,
      firstRow: g.firstRow,
      message,
      found: g.values.map((v) => `“${v.value}” (${v.count})`).join(", "),
    };
  });
}
