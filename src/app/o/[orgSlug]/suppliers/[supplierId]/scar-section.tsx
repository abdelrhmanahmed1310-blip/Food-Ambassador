import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { ScarRaiseForm } from "@/components/foodsafety/scar-forms";
import { ScarTable } from "@/components/foodsafety/scar-table";
import { Badge, Card } from "@/components/ui/primitives";
import { holdsAnyGrant } from "@/modules/access/authorize";
import { listAudits } from "@/modules/foodsafety/quality";
import { canManageScars, canViewScars, listScars } from "@/modules/foodsafety/scar";
import { addDays, businessDate } from "@/modules/inventory/rules";
import type { TenantContext } from "@/modules/tenancy/context";
import { raiseScarAction } from "../scar-actions";

/** Corrective action requests and audits of this supplier (ADR-308). */
export async function ScarSection({
  ctx,
  orgSlug,
  supplierId,
}: {
  ctx: TenantContext;
  orgSlug: string;
  supplierId: string;
}) {
  if (!canViewScars(ctx)) return null;
  const [t, format, scars, audits] = await Promise.all([
    getTranslations("scar"),
    getFormatter(),
    listScars(ctx, { supplierId }),
    holdsAnyGrant(ctx.grants, "foodsafety.view")
      ? listAudits(ctx, { supplierId })
      : Promise.resolve([]),
  ]);
  return (
    <Card title={t("supplierTitle")}>
      <div className="space-y-4" data-testid="supplier-quality">
        <ScarTable rows={scars} orgSlug={orgSlug} showSupplier={false} />
        {audits.length ? (
          <div>
            <h3 className="mb-2 text-sm font-semibold">{t("supplierAudits")}</h3>
            <ul className="space-y-1 text-sm">
              {audits.map((a) => (
                <li key={a.id}>
                  <Link
                    href={`/o/${orgSlug}/food-safety/audits/${a.id}`}
                    className="ltr-value text-primary font-mono text-xs hover:underline"
                  >
                    {a.number}
                  </Link>{" "}
                  {format.dateTime(a.plannedOn, { dateStyle: "medium", timeZone: "UTC" })}
                  {a.result ? <span className="text-muted"> · {a.result}</span> : null}
                  {a.passed === false ? (
                    <span className="ms-2">
                      <Badge tone="danger">{t("auditFailed")}</Badge>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {canManageScars(ctx) ? (
          <div className="border-border border-t pt-4">
            <h3 className="mb-2 text-sm font-semibold">{t("raiseTitle")}</h3>
            <ScarRaiseForm
              action={raiseScarAction.bind(null, orgSlug)}
              suppliers={[]}
              defaults={{ supplierId }}
              dueDefault={addDays(businessDate(ctx.timeZone), 14)}
            />
          </div>
        ) : null}
        <p className="text-xs">
          <Link
            href={`/o/${orgSlug}/suppliers/corrective-requests`}
            className="text-primary hover:underline"
          >
            {t("allRequests")}
          </Link>
        </p>
      </div>
    </Card>
  );
}
