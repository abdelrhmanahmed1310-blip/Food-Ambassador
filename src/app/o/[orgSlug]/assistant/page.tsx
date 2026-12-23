import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ChatScreen } from "@/components/assistant/chat-screen";
import { PageHeader } from "@/components/ui/primitives";
import { areaForPath } from "@/modules/assistant/context-rules";
import { canUseAssistant } from "@/modules/assistant/service";
import { suggestedPrompts } from "@/modules/assistant/suggestions";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Questions in plain language, answered from the app's own reports (ADR-122). */
export default async function AssistantPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/assistant">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canUseAssistant(ctx)) notFound();
  // Asked from a page (ADR-306): its area, and questions suggested for it.
  const from = typeof sp.from === "string" ? sp.from.slice(0, 200) : "";
  const area = areaForPath(from);
  const [t, tc, format, suggestions] = await Promise.all([
    getTranslations("assistant"),
    getTranslations("assistantContext"),
    getFormatter(),
    suggestedPrompts(ctx, area),
  ]);
  const value = (v: string | null, unit: string) =>
    v === null
      ? ""
      : unit === "PERCENT"
        ? format.number(Number(v) / 100, { style: "percent", maximumFractionDigits: 1 })
        : format.number(Number(v));
  const prompts = [
    ...suggestions.fromData.map((tile) =>
      tc(`fromTiles.${tile.key}`, { value: value(tile.value, tile.unit), days: tile.days ?? 0 }),
    ),
    ...(["q1", "q2", "q3"] as const).map((q) => tc(`areas.${area}.prompts.${q}`)),
  ].slice(0, 6);
  return (
    <>
      <PageHeader title={t("title")} description={t("hint")} />
      <ChatScreen
        ctx={ctx}
        orgSlug={orgSlug}
        mode="BUSINESS"
        chosenId={sp.c}
        from={from}
        context={{ label: tc("askingFrom", { area: tc(`areas.${area}.name`) }), prompts }}
      />
    </>
  );
}
