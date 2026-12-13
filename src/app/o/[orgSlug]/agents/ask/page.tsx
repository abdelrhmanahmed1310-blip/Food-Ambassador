import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChatScreen } from "@/components/assistant/chat-screen";
import { PageHeader } from "@/components/ui/primitives";
import { canUseAssistant } from "@/modules/assistant/service";
import { canSeeAgents } from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Ask about the agents in Arabic or English; Claude answers from their records (ADR-189). */
export default async function AskAgentsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/ask">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx) || !canUseAssistant(ctx)) notFound();
  const t = await getTranslations("agents");
  return (
    <>
      <PageHeader title={t("askTitle")} description={t("askHint")} />
      <ChatScreen
        ctx={ctx}
        orgSlug={orgSlug}
        mode="AGENTS"
        chosenId={sp.c}
        intro={t("askIntro")}
        examples={[t("askExample1"), t("askExample2"), t("askExample3"), t("askExample4")]}
      />
    </>
  );
}
