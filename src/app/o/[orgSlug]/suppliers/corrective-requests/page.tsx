import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ScarTable } from "@/components/foodsafety/scar-table";
import { PageHeader } from "@/components/ui/primitives";
import { canViewScars, listScars } from "@/modules/foodsafety/scar";
import { requireTenant } from "@/modules/tenancy/require-tenant";

/** Every supplier corrective action request (ADR-308). */
export default async function ScarsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/suppliers/corrective-requests">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canViewScars(ctx)) notFound();
  const all = sp.all === "1";
  const [t, tc, rows] = await Promise.all([
    getTranslations("scar"),
    getTranslations("common"),
    listScars(ctx, { open: !all }),
  ]);
  const base = `/o/${orgSlug}/suppliers/corrective-requests`;
  return (
    <>
      <PageHeader title={t("listTitle")} description={t("listHint")} />
      <div className="space-y-4">
        <nav className="flex gap-3 text-sm">
          <Link href={base} className={!all ? "font-semibold" : "text-primary hover:underline"}>
            {t("openOnly")}
          </Link>
          <Link
            href={`${base}?all=1`}
            className={all ? "font-semibold" : "text-primary hover:underline"}
          >
            {tc("all")}
          </Link>
        </nav>
        <ScarTable rows={rows} orgSlug={orgSlug} />
      </div>
    </>
  );
}
