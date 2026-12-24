import { getFormatter, getTranslations } from "next-intl/server";
import { Alert } from "@/components/ui/primitives";

/** Where a document or plan came from, when Claude wrote its first draft (ADR-304). */
export async function AiDraftNotice({
  draft,
  timeZone,
}: {
  draft: { model: string; request: string; verifyPoints: unknown; createdAt: Date } | null;
  timeZone: string;
}) {
  if (!draft) return null;
  const [t, format] = await Promise.all([getTranslations("aiDrafts"), getFormatter()]);
  const points = Array.isArray(draft.verifyPoints)
    ? draft.verifyPoints.filter((p): p is string => typeof p === "string")
    : [];
  return (
    <div data-testid="ai-draft-notice">
      <Alert tone="info">
        <p className="font-medium">{t("noticeTitle")}</p>
        <p className="mt-1 text-sm">
          {t("noticeBody", {
            model: draft.model,
            at: format.dateTime(draft.createdAt, { dateStyle: "medium", timeZone }),
          })}
        </p>
        <p className="mt-1 text-sm">
          {t("requested")}: <bdi>{draft.request}</bdi>
        </p>
        {points.length ? (
          <>
            <p className="mt-2 text-sm font-medium">{t("verifyTitle")}</p>
            <ul className="list-disc ps-5 text-sm">
              {points.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </>
        ) : null}
      </Alert>
    </div>
  );
}
