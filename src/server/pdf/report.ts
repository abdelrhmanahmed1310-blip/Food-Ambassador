import "server-only";
import path from "node:path";
import PDFDocument from "pdfkit";
import { keepArabicSpaces, type PdfColumn } from "./document";

/**
 * Branded reports (DECISIONS.md ADR-314): the Food Ambassador logo and brand
 * red (ADR-077), the organization's legal name, a title and reference, then
 * sections of facts, paragraphs and tables. Every page carries a footer that
 * says what the report is and is not, when it was generated and by whom, and
 * the page number. Same fonts and Arabic handling as ADR-089 documents.
 */

export interface ReportSection {
  heading: string;
  facts?: Array<[string, string]>;
  paragraphs?: string[];
  table?: { columns: PdfColumn[]; rows: string[][]; empty?: string };
}

export interface ReportInput {
  title: string;
  reference: string;
  language: "en" | "ar";
  organization: { name: string; lines: string[] };
  /** "Generated" and its value (date and name), kept apart so Arabic and digits never share a string. */
  generated: { label: string; value: string };
  /** What the report is and is not: printed on every page. */
  notice: string;
  sections: ReportSection[];
}

const FONTS = path.join(process.cwd(), "assets", "fonts");
const BRAND = path.join(process.cwd(), "assets", "brand");
const MARGIN = 40;
const RED = "#a3151b";
const GREY = "#555555";
const LINE = "#d0d0d0";
const FOOTER = 46;

export async function renderReport(input: ReportInput): Promise<Uint8Array> {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: MARGIN + FOOTER },
    bufferPages: true,
    info: { Title: `${input.title} ${input.reference}`, Author: input.organization.name },
  });
  doc.registerFont("regular", path.join(FONTS, "DejaVuSans.ttf"));
  doc.registerFont("bold", path.join(FONTS, "DejaVuSans-Bold.ttf"));
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve) => doc.on("end", () => resolve()));

  const text = (value: string, ...rest: unknown[]) =>
    (doc.text as (...a: unknown[]) => PDFKit.PDFDocument)(keepArabicSpaces(value), ...rest);
  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN - FOOTER;
  const ensure = (h: number) => {
    if (doc.y + h > bottom()) doc.addPage();
  };

  // Header: logo, organization, then title and reference on the right.
  const top = doc.y;
  doc.image(path.join(BRAND, `logo-${input.language}.png`), MARGIN, top, { width: 46, height: 46 });
  doc.font("bold").fontSize(12).fillColor("black");
  text(input.organization.name, MARGIN + 56, top + 2, { width: width * 0.5 });
  doc.font("regular").fontSize(8.5).fillColor(GREY);
  for (const l of input.organization.lines) text(l, { width: width * 0.5 });
  const leftEnd = Math.max(doc.y, top + 46);
  doc.font("bold").fontSize(15).fillColor(RED);
  text(input.title, MARGIN, top, { width, align: "right" });
  doc.font("regular").fontSize(10).fillColor("black");
  text(input.reference, { width, align: "right" });
  doc.y = Math.max(leftEnd, doc.y) + 8;
  doc
    .moveTo(MARGIN, doc.y)
    .lineTo(MARGIN + width, doc.y)
    .strokeColor(RED)
    .lineWidth(1.5)
    .stroke();
  doc.y += 12;

  for (const s of input.sections) {
    ensure(40);
    doc.font("bold").fontSize(11).fillColor(RED);
    text(s.heading, MARGIN, doc.y, { width });
    const hy = doc.y + 2;
    doc
      .moveTo(MARGIN, hy)
      .lineTo(MARGIN + width, hy)
      .strokeColor(LINE)
      .lineWidth(0.5)
      .stroke();
    doc.y = hy + 6;
    doc.fillColor("black");

    for (const [label, value] of s.facts ?? []) {
      doc.font("regular").fontSize(9);
      const h = Math.max(
        doc.heightOfString(keepArabicSpaces(label), { width: width * 0.32 }),
        doc.heightOfString(keepArabicSpaces(value), { width: width * 0.66 }),
      );
      ensure(h + 4);
      const fy = doc.y;
      doc.fillColor(GREY);
      text(label, MARGIN, fy, { width: width * 0.32 });
      doc.fillColor("black");
      text(value, MARGIN + width * 0.34, fy, { width: width * 0.66 });
      doc.y = fy + h + 4;
    }

    for (const p of s.paragraphs ?? []) {
      doc.font("regular").fontSize(9.5).fillColor("black");
      ensure(Math.min(doc.heightOfString(keepArabicSpaces(p), { width }) + 4, 60));
      text(p, MARGIN, doc.y, { width });
      doc.y += 4;
    }

    if (s.table) {
      const { columns, rows } = s.table;
      if (rows.length === 0) {
        doc.font("regular").fontSize(9).fillColor(GREY);
        text(s.table.empty ?? "—", MARGIN, doc.y, { width });
        doc.fillColor("black");
      } else {
        const total = columns.reduce((a, c) => a + c.width, 0);
        const xs: number[] = [];
        let x = MARGIN;
        for (const c of columns) {
          xs.push(x);
          x += (c.width / total) * width;
        }
        const colWidth = (i: number) => (columns[i].width / total) * width - 6;
        const header = () => {
          ensure(40);
          const ty = doc.y;
          doc
            .rect(MARGIN, ty - 3, width, 18)
            .fill("#f3e6e6")
            .fillColor("black");
          doc.font("bold").fontSize(8.5);
          columns.forEach((c, i) =>
            text(c.label, xs[i] + 3, ty, { width: colWidth(i), align: c.align ?? "left" }),
          );
          doc.y = ty + 18;
        };
        header();
        doc.font("regular").fontSize(8.5);
        for (const row of rows) {
          const h =
            Math.max(
              12,
              ...row.map((cell, i) =>
                doc.heightOfString(keepArabicSpaces(cell), { width: colWidth(i) }),
              ),
            ) + 6;
          if (doc.y + h > bottom()) {
            doc.addPage();
            header();
            doc.font("regular").fontSize(8.5);
          }
          const ry = doc.y;
          row.forEach((cell, i) =>
            text(cell, xs[i] + 3, ry + 2, {
              width: colWidth(i),
              align: columns[i].align ?? "left",
            }),
          );
          doc
            .moveTo(MARGIN, ry + h)
            .lineTo(MARGIN + width, ry + h)
            .strokeColor(LINE)
            .lineWidth(0.5)
            .stroke();
          doc.y = ry + h;
        }
      }
    }
    doc.y += 12;
  }

  // Footer on every page: what this is, when generated and by whom, page number.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Writing below the bottom margin would start a new page: lift it for the footer.
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const fy = doc.page.height - MARGIN - FOOTER + 8;
    doc
      .moveTo(MARGIN, fy)
      .lineTo(MARGIN + width, fy)
      .strokeColor(RED)
      .lineWidth(0.75)
      .stroke();
    doc.font("regular").fontSize(7).fillColor(GREY);
    text(input.notice, MARGIN, fy + 5, { width, height: 22, ellipsis: true });
    const rtl = input.language === "ar";
    const third = width / 3;
    text(input.generated.label, MARGIN + (rtl ? third * 2 : 0), fy + 30, {
      width: third,
      align: rtl ? "right" : "left",
      lineBreak: false,
    });
    text(input.generated.value, MARGIN + third, fy + 30, {
      width: third,
      align: "center",
      lineBreak: false,
    });
    text(`${i + 1} / ${range.count}`, MARGIN + (rtl ? 0 : third * 2), fy + 30, {
      width: third,
      align: rtl ? "left" : "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = margin;
  }
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}
