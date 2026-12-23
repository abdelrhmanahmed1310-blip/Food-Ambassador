import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { NewDocumentForm } from "@/components/foodsafety/document-forms";
import { AiSopDraftForm } from "@/components/foodsafety/ai-draft-forms";
import { Card, PageHeader } from "@/components/ui/primitives";
import { canDraftWithAi } from "@/modules/foodsafety/ai-drafts";
import { holdsAnyGrant } from "@/modules/access/authorize";
import { branchOptions } from "@/modules/foodsafety/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createDocumentAction, draftSopAction } from "../actions";

export default async function NewDocumentPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/documents/new">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!holdsAnyGrant(ctx.grants, "foodsafety.manage")) notFound();
  const [t, branches, aiOn] = await Promise.all([
    getTranslations(),
    branchOptions(ctx, "foodsafety.manage"),
    canDraftWithAi(ctx),
  ]);
  const branchList = branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }));
  return (
    <>
      <PageHeader title={t("fsDocs.newTitle")} description={t("fsDocs.hint")} />
      <Card>
        <NewDocumentForm
          action={createDocumentAction.bind(null, orgSlug)}
          branches={branches.map((b) => ({ value: b.id, label: `${b.code} — ${b.name}` }))}
        />
      </Card>
      {/* A first draft by Claude, for people to review and approve (ADR-304). */}
      <Card title={t("aiDrafts.sopTitle")}>
        {aiOn ? (
          <>
            <p className="text-muted mb-3 text-sm">{t("aiDrafts.sopHint")}</p>
            <AiSopDraftForm action={draftSopAction.bind(null, orgSlug)} branches={branchList} />
          </>
        ) : (
          <p className="text-muted text-sm">{t("aiDrafts.off")}</p>
        )}
      </Card>
    </>
  );
}
