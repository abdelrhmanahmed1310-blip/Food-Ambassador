import "server-only";
import { getLocale } from "next-intl/server";

/** Number and date formatting for PDFs in the user's language (Latin digits). */
export async function pdfFormat() {
  const locale = `${await getLocale()}-u-nu-latn`;
  const num = (digits: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const qty = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  return {
    money: (v: { toString(): string }, currency: string) =>
      `${num(2).format(Number(v.toString()))} ${currency}`,
    price: (v: { toString(): string }) =>
      new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(
        Number(v.toString()),
      ),
    quantity: (v: { toString(): string }) => qty.format(Number(v.toString())),
    percent: (v: { toString(): string }) =>
      `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v.toString()) * 100)} %`,
    date: (d: Date) => d.toISOString().slice(0, 10),
  };
}

/** Formatting for branded reports (ADR-314): dates in the organization's time zone, Latin digits. */
export async function reportFormat(timeZone: string) {
  const locale = `${await getLocale()}-u-nu-latn`;
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  // YYYY-MM-DD HH:mm in the organization's time zone: no words, so it sits safely in Arabic text.
  const dt = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  });
  return {
    date: (d: Date) => d.toISOString().slice(0, 10),
    dateTime: (d: Date) => dt.format(d).replace(",", ""),
    number: (v: { toString(): string }) => num.format(Number(v.toString())),
    money: (v: { toString(): string }, currency: string) =>
      `${money.format(Number(v.toString()))} ${currency}`,
  };
}
