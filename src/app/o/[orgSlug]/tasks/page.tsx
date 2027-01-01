import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/forms/fields";
import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { inbox } from "@/modules/recommendations/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { completeTaskAction } from "../recommendations/actions";

/** Tasks & Approvals: one inbox for what waits on this person (ADR-323). */
export default async function TasksPage({ params }: PageProps<"/o/[orgSlug]/tasks">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  const [t, box] = await Promise.all([getTranslations("recommendations"), inbox(ctx)]);
  const base = `/o/${orgSlug}`;
  const item = (r: {
    id: string;
    number: string;
    issue: string;
    dueOn: string;
    overdue: boolean;
  }) => (
    <li key={r.id} className="text-sm">
      <Link href={`${base}/recommendations/${r.id}`} className="text-primary hover:underline">
        {r.number} — {r.issue}
      </Link>
      <span className="text-muted"> · {t("dueLine", { date: r.dueOn })}</span>
      {r.overdue ? (
        <span className="ms-2">
          <Badge tone="danger">{t("overdue")}</Badge>
        </span>
      ) : null}
    </li>
  );
  const section = (key: string, list: Array<Parameters<typeof item>[0]>) => (
    <Card title={t(`inbox.${key as "toDecide"}`, { count: list.length })}>
      {list.length === 0 ? (
        <p className="text-muted text-sm">{t("inbox.none")}</p>
      ) : (
        <ul className="space-y-1" data-testid={`inbox-${key}`}>
          {list.map(item)}
        </ul>
      )}
    </Card>
  );
  return (
    <>
      <PageHeader title={t("inboxTitle")} description={t("inboxIntro")} />
      <div className="space-y-6">
        <Card title={t("inbox.myTasks", { count: box.tasks.length })}>
          {box.tasks.length === 0 ? (
            <p className="text-muted text-sm">{t("inbox.none")}</p>
          ) : (
            <ul className="space-y-2" data-testid="inbox-tasks">
              {box.tasks.map((task) => (
                <li key={task.id} className="flex flex-wrap items-center gap-3 text-sm">
                  <span>{task.title}</span>
                  <Link
                    href={`${base}/recommendations/${task.recommendation.id}`}
                    className="text-primary text-xs hover:underline"
                  >
                    {task.recommendation.number}
                  </Link>
                  <span className="text-muted text-xs">{t("dueLine", { date: task.dueOn })}</span>
                  {task.overdue ? <Badge tone="danger">{t("overdue")}</Badge> : null}
                  <ActionForm
                    action={completeTaskAction.bind(null, orgSlug, task.id)}
                    submitLabel={t("markDone")}
                    submitVariant="secondary"
                    className=""
                  >
                    {null}
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {section("toDecide", box.toDecide)}
        {section("toImplement", box.toImplement)}
        {section("toVerify", box.toVerify)}
        <Card title={t("inbox.elsewhere")}>
          <ul className="space-y-1 text-sm" data-testid="inbox-elsewhere">
            <li>
              <Link href={`${base}/attention`} className="text-primary hover:underline">
                {t("inbox.attention", { count: box.elsewhere.attention })}
              </Link>
            </li>
            {box.elsewhere.agentProposals !== null ? (
              <li>
                <Link href={`${base}/agents/inbox`} className="text-primary hover:underline">
                  {t("inbox.agentProposals", { count: box.elsewhere.agentProposals })}
                </Link>
              </li>
            ) : null}
          </ul>
          {box.can.propose ? (
            <p className="mt-3 text-sm">
              <Link href={`${base}/recommendations`} className="text-primary hover:underline">
                {t("toRecommendations")}
              </Link>
            </p>
          ) : null}
        </Card>
      </div>
    </>
  );
}
