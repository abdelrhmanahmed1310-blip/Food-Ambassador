import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Card, EmptyState, PageHeader } from "@/components/ui/primitives";
import { canUseHub, listHubRequests } from "@/modules/agents/hub";
import { HUB_TOPICS } from "@/modules/agents/hub-rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { askHubAction } from "./actions";

/** Intelligence Hub: one request, the roles that cover it, one plan (ADR-325). */
export default async function HubPage({ params }: PageProps<"/o/[orgSlug]/agents/hub">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canUseHub(ctx)) notFound();
  const [t, tc, format, list] = await Promise.all([
    getTranslations("hub"),
    getTranslations("common"),
    getFormatter(),
    listHubRequests(ctx),
  ]);
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("askTitle")}>
          <p className="text-muted mb-3 text-xs">{t("askHint")}</p>
          <ActionForm
            action={askHubAction.bind(null, orgSlug)}
            submitLabel={t("ask")}
            className="grid gap-3 sm:grid-cols-3"
          >
            <div className="sm:col-span-2">
              <TextField
                name="question"
                label={t("question")}
                hint={t("questionHint")}
                optionalLabel={tc("optional")}
              />
            </div>
            <SelectField
              name="topic"
              label={t("topic")}
              placeholder={t("topicAuto")}
              options={HUB_TOPICS.map((k) => ({ value: k, label: t(`topics.${k}`) }))}
            />
          </ActionForm>
        </Card>
        <Card title={t("historyTitle")}>
          {list.length === 0 ? (
            <EmptyState title={t("noRequests")} hint={t("noRequestsHint")} />
          ) : (
            <ul className="space-y-1 text-sm" data-testid="hub-history">
              {list.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/o/${orgSlug}/agents/hub/${r.id}`}
                    className="text-primary hover:underline"
                  >
                    {r.number} — {r.question ?? t(`topics.${r.topic as "GENERAL"}`)}
                  </Link>
                  <span className="text-muted">
                    {" "}
                    · {t(`topics.${r.topic as "GENERAL"}`)} ·{" "}
                    {format.dateTime(r.createdAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
