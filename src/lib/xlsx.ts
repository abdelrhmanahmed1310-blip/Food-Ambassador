import ExcelJS from "exceljs";
import { parseCsv, toCsv, unescapeFormulaGuard } from "./csv";

/**
 * Excel export (DECISIONS.md ADR-089): the same rows as the CSV export, as
 * an .xlsx workbook — so the two formats can never disagree. Numbers become
 * numbers (sums work in Excel) except in identifier columns (codes, SKUs,
 * numbers, references, phones, VAT and account numbers) and values that
 * would lose meaning as a number (leading zeros, more than 15 digits).
 */

const IDENTIFIER =
  /(^|_)(code|sku|number|no|ref|reference|phone|vat|tax|id|account|barcode|lot|entry)(_|$)/i;
const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** Whether a CSV cell becomes a number in the workbook. */
export function isNumericCell(header: string, value: string): boolean {
  if (IDENTIFIER.test(header)) return false;
  if (!NUMBER.test(value)) return false;
  return value.replace(/[-.]/g, "").length <= 15;
}

export async function csvToXlsx(csv: string, sheetName = "Export"): Promise<Uint8Array> {
  const [headers = [], ...rows] = parseCsv(csv.replace(/^﻿/, ""));
  const book = new ExcelJS.Workbook();
  book.creator = "Food Ambassador";
  const sheet = book.addWorksheet(sheetName.slice(0, 31));
  sheet.addRow(headers);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const row of rows) {
    if (row.length === 1 && row[0] === "") continue;
    sheet.addRow(row.map((v, i) => (isNumericCell(headers[i] ?? "", v) ? Number(v) : v)));
  }
  headers.forEach((h, i) => {
    const longest = Math.max(h.length, ...rows.slice(0, 500).map((r) => (r[i] ?? "").length));
    sheet.getColumn(i + 1).width = Math.min(Math.max(longest + 2, 8), 60);
  });
  return new Uint8Array(await book.xlsx.writeBuffer());
}

// ─── Import templates (ADR-272) ───

export interface TemplateColumn {
  column: string;
  required: boolean;
  en: string;
  ar: string;
}

export interface TemplateDirections {
  title: { en: string; ar: string };
  intro: ReadonlyArray<{ en: string; ar: string }>;
  columns: readonly TemplateColumn[];
}

/** The sheet an upload is read from; any other sheet (Directions) is ignored. */
export const DATA_SHEET = "Data";
export const DIRECTIONS_SHEET = "Directions";

/**
 * An import template as a workbook (ADR-272): a Data sheet with the columns
 * and example rows of the CSV template, every cell kept as text so Excel
 * does not turn codes, dates or leading zeros into something else; and a
 * Directions sheet saying, in English and Arabic, what each column takes.
 */
export async function templateWorkbook(
  csv: string,
  directions: TemplateDirections,
): Promise<Uint8Array> {
  const [headers = [], ...rows] = parseCsv(csv.replace(/^﻿/, ""));
  const book = new ExcelJS.Workbook();
  book.creator = "Food Ambassador";
  const data = book.addWorksheet(DATA_SHEET);
  data.addRow(headers);
  for (const row of rows)
    if (!(row.length === 1 && row[0] === "")) data.addRow(row.map(unescapeFormulaGuard));
  data.getRow(1).font = { bold: true };
  data.views = [{ state: "frozen", ySplit: 1 }];
  headers.forEach((h, i) => {
    const col = data.getColumn(i + 1);
    col.numFmt = "@";
    col.width = Math.min(Math.max(h.length + 4, 14), 40);
  });

  const help = book.addWorksheet(DIRECTIONS_SHEET, { views: [{ rightToLeft: false }] });
  help.columns = [{ width: 22 }, { width: 12 }, { width: 70 }, { width: 70 }];
  const title = help.addRow([directions.title.en, "", "", directions.title.ar]);
  title.font = { bold: true, size: 14 };
  help.addRow([]);
  for (const line of directions.intro) {
    const r = help.addRow([line.en, "", "", line.ar]);
    help.mergeCells(r.number, 1, r.number, 3);
    r.alignment = { wrapText: true, vertical: "top" };
    r.getCell(4).alignment = { wrapText: true, vertical: "top", horizontal: "right" };
  }
  help.addRow([]);
  const head = help.addRow(["Column", "Required", "What to enter", "ما يجب إدخاله"]);
  head.font = { bold: true };
  for (const c of directions.columns) {
    const r = help.addRow([c.column, c.required ? "Yes / نعم" : "No / لا", c.en, c.ar]);
    r.alignment = { wrapText: true, vertical: "top" };
    r.getCell(4).alignment = { wrapText: true, vertical: "top", horizontal: "right" };
    r.getCell(1).font = { bold: true };
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}

/** A cell as the text a CSV would hold: dates as YYYY-MM-DD, formulas as their result. */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("richText" in value) return value.richText.map((t) => t.text).join("");
    if ("text" in value) return String(value.text);
    if ("error" in value) return "";
  }
  return String(value);
}

/**
 * The rows of an uploaded workbook as CSV text, for the same import as a CSV
 * file (ADR-272): the Data sheet, or the first sheet when there is none.
 * Empty rows at the end are left out. Null when the file is not a workbook.
 */
export async function xlsxToCsv(buffer: ArrayBuffer): Promise<string | null> {
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(buffer);
  } catch {
    return null;
  }
  const sheet = book.getWorksheet(DATA_SHEET) ?? book.worksheets[0];
  if (!sheet) return null;
  const rows: string[][] = [];
  const width = sheet.getRow(1).cellCount;
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const cells: string[] = [];
    for (let i = 1; i <= width; i++) cells.push(cellText(row.getCell(i).value).trim());
    rows.push(cells);
  });
  while (rows.length && rows[rows.length - 1]!.every((c) => c === "")) rows.pop();
  if (!rows.length) return "";
  const [headers, ...body] = rows;
  return toCsv(headers!, body);
}
