import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { RequirementForm } from "@/components/foodsafety/requirement-forms";
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui/primitives";
import { holdsAnyGrant } from "@/modules/access/authorize";
import { canManageRequirements, listRequirements } from "@/modules/foodsafety/requirements";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createRequirementAction } from "../requirement-actions";

const STATE_TONE = {
  DRAFT: "warning",
  VERIFIED: "success",
  REVIEW_DUE: "danger",
  RETIRED: "muted",
} as const;

/** The regulatory requirements library (ADR-310). */
export default async function RequirementsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/food-safety/requirements">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!holdsAnyGrant(ctx.grants, "foodsafety.view")) notFound();
  const retired = sp.retired === "1";
  const [t, rows] = await Promise.all([
    getTranslations("requirements"),
    listRequirements(ctx, { includeRetired: retired }),
  ]);
  const base = `/o/${orgSlug}/food-safety/requirements`;
  return (
    <>
      <PageHeader title={t("listTitle")} description={t("listHint")} />
      <div className="space-y-6">
        <Alert tone="info">{t("governance")}</Alert>
        <nav className="flex gap-3 text-sm">
          <Link href={base} className={!retired ? "font-semibold" : "text-primary hover:underline"}>
            {t("current")}
          </Link>
          <Link
            href={`${base}?retired=1`}
            className={retired ? "font-semibold" : "text-primary hover:underline"}
          >
            {t("withRetired")}
          </Link>
        </nav>
        {rows.length === 0 ? (
          <EmptyState title={t("empty")} hint={t("emptyHint")} />
        ) : (
          <Table label={t("listTitle")}>
            <thead>
              <tr>
                <Th>{t("code")}</Th>
                <Th>{t("jurisdiction")}</Th>
                <Th>{t("title")}</Th>
                <Th>{t("source")}</Th>
                <Th>{t("state")}</Th>
              </tr>
            </thead>
            <tbody data-testid="requirements">
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <Link
                      href={`${base}/${r.id}`}
                      className="ltr-value text-primary font-mono text-xs hover:underline"
                    >
                      {r.code}
                    </Link>
                    <span className="text-muted block text-xs">
                      {t(`categories.${r.category as "OTHER"}`)}
                    </span>
                  </Td>
                  <Td>
                    <span className="ltr-value font-mono text-xs">{r.jurisdiction}</span>
                    <span className="text-muted block text-xs">{r.authority}</span>
                  </Td>
                  <Td>{r.title}</Td>
                  <Td className="text-xs">
                    {r.sourceTitle}, {r.sourceReference}
                  </Td>
                  <Td>
                    <Badge tone={STATE_TONE[r.state]}>{t(`states.${r.state}`)}</Badge>
                    {r.state !== "DRAFT" && r.state !== "RETIRED" && r.links === 0 ? (
                      <span className="ms-1">
                        <Badge tone="warning">{t("noControl")}</Badge>
                      </span>
                    ) : null}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {canManageRequirements(ctx) ? (
          <Card title={t("newTitle")}>
            <RequirementForm
              action={createRequirementAction.bind(null, orgSlug)}
              submitLabel={t("add")}
            />
          </Card>
        ) : null}
      </div>
    </>
  );
}
