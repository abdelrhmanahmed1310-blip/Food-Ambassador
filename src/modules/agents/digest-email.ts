import "server-only";
import { createTranslator } from "next-intl";
import ar from "@/i18n/messages/ar.json";
import en from "@/i18n/messages/en.json";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The weekly agent summary as an email (DECISIONS.md ADR-255): the same
 * words as the in-app notice, in the person's language, with a link to the
 * Agents → Weekly page. Figures only, no proposal titles or names.
 */
export function weeklyDigestEmail(input: {
  locale: string;
  organization: string;
  params: Record<string, string | number>;
  link: string;
}) {
  const locale = input.locale === "ar" ? "ar" : "en";
  // The catalogs are JSON; keys are checked by the message tests, not by types here.
  const t = (createTranslator as unknown as (o: object) => unknown)({
    locale,
    messages: locale === "ar" ? ar : en,
    namespace: "notifications",
  }) as (key: string, values?: Record<string, string | number>) => string;
  const values = {
    overdue: 0,
    snoozed: 0,
    closed: 0,
    setup: 0,
    dataGaps: 0,
    targets: 0,
    targetsMet: 0,
    changes: 0,
    goLiveLeft: 0,
    ...input.params,
  };
  const subject = t("emailSubjects.AGENT_WEEKLY_DIGEST", {
    organization: input.organization,
    from: String(input.params.from ?? ""),
    to: String(input.params.to ?? ""),
  });
  const body = t("kinds.AGENT_WEEKLY_DIGEST", values);
  const open = t("emailOpen");
  const footer = t("emailFooter");
  const dir = locale === "ar" ? "rtl" : "ltr";
  return {
    subject,
    text: `${body}\n\n${open}: ${input.link}\n\n${footer}`,
    html:
      `<div dir="${dir}" lang="${locale}" style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">` +
      `<p>${escape(body)}</p>` +
      `<p><a href="${escape(input.link)}">${escape(open)}</a></p>` +
      `<p style="color:#666;font-size:12px">${escape(footer)}</p></div>`,
  };
}
