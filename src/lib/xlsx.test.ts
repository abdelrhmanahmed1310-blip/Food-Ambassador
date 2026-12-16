import ExcelJS from "exceljs";
import { parseCsv } from "./csv";
import { describe, expect, it } from "vitest";
import { toCsv } from "./csv";
import {
  DATA_SHEET,
  DIRECTIONS_SHEET,
  csvToXlsx,
  isNumericCell,
  templateWorkbook,
  xlsxToCsv,
} from "./xlsx";

describe("Excel export (ADR-089)", () => {
  it("keeps identifiers as text and amounts as numbers", () => {
    expect(isNumericCell("quantity", "12.5")).toBe(true);
    expect(isNumericCell("net_base", "-3.20")).toBe(true);
    expect(isNumericCell("sku", "1001")).toBe(false);
    expect(isNumericCell("supplier_vat_number", "300000000000003")).toBe(false);
    expect(isNumericCell("account", "2100")).toBe(false);
    expect(isNumericCell("quantity", "0050")).toBe(false); // leading zero
    expect(isNumericCell("value", "1234567890123456")).toBe(false); // too long for Excel
    expect(isNumericCell("name", "Olive oil")).toBe(false);
  });

  it("writes the same rows as the CSV, Arabic included", async () => {
    const csv = toCsv(
      ["sku", "name", "quantity", "value"],
      [
        ["0042", "زيت زيتون", "12.5", "100.00"],
        ["TAHINI", "Tahini, 1kg", "3", null],
      ],
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await csvToXlsx(csv, "Stock")).buffer as ArrayBuffer);
    const sheet = book.getWorksheet("Stock")!;
    expect(sheet.getRow(1).values).toEqual([undefined, "sku", "name", "quantity", "value"]);
    expect(sheet.getRow(2).values).toEqual([undefined, "0042", "زيت زيتون", 12.5, 100]);
    expect(sheet.getRow(3).getCell(2).value).toBe("Tahini, 1kg");
    expect(sheet.rowCount).toBe(3);
  });
});

describe("import templates (ADR-272)", () => {
  it("has a Data and a Directions sheet, and reads back as the CSV template", async () => {
    const { IMPORT_TEMPLATES } = await import("@/modules/imports/templates");
    for (const t of Object.values(IMPORT_TEMPLATES)) {
      const bytes = await templateWorkbook(t.csv, t.directions);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(bytes.buffer as ArrayBuffer);
      expect(book.worksheets.map((s) => s.name)).toEqual([DATA_SHEET, DIRECTIONS_SHEET]);
      // Every column of the template is explained in the directions, and nothing else.
      const headers = parseCsv(t.csv)[0]!;
      expect(t.directions.columns.map((c) => c.column)).toEqual(headers);
      const back = await xlsxToCsv(bytes.buffer as ArrayBuffer);
      expect(parseCsv(back!)).toEqual(
        parseCsv(t.csv).filter((r) => !(r.length === 1 && r[0] === "")),
      );
    }
  }, 30_000);

  it("reads what people type in Excel as the import expects", async () => {
    const book = new ExcelJS.Workbook();
    const help = book.addWorksheet("Notes");
    help.addRow(["ignored"]);
    const data = book.addWorksheet(DATA_SHEET);
    data.addRow(["date", "sku", "quantity", "unit_cost"]);
    data.addRow([
      new Date(Date.UTC(2027, 0, 31)),
      "RICE-5KG",
      25,
      { formula: "40+2.5", result: 42.5 },
    ]);
    data.addRow([]);
    const csv = await xlsxToCsv((await book.xlsx.writeBuffer()) as ArrayBuffer);
    // The Data sheet, not the first one; dates as YYYY-MM-DD, formulas as their result; empty rows dropped.
    expect(parseCsv(csv!)).toEqual([
      ["date", "sku", "quantity", "unit_cost"],
      ["2027-01-31", "RICE-5KG", "25", "42.5"],
    ]);
    expect(
      await xlsxToCsv(new TextEncoder().encode("not a workbook").buffer as ArrayBuffer),
    ).toBeNull();
  });
});
