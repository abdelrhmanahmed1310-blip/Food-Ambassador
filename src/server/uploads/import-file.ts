import "server-only";
import { xlsxToCsv } from "@/lib/xlsx";

/**
 * The text of an uploaded import file (ADR-272): an Excel workbook's Data
 * sheet as CSV, or a CSV file as it is. Null for a workbook that cannot be
 * read, so the import reports a malformed file.
 */
export async function importFileText(file: File): Promise<string | null> {
  const isWorkbook =
    /\.xlsx$/i.test(file.name) ||
    file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (!isWorkbook) return file.text();
  return xlsxToCsv(await file.arrayBuffer());
}
