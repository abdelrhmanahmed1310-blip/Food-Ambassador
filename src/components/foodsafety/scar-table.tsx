import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge, EmptyState, Table, Td, Th } from "@/components/ui/primitives";
import type { listScars } from "@/modules/foodsafety/scar";

const TONE = {
  OPEN: "warning",
  RESPONDED: "neutral",
  CLOSED: "success",
  CANCELLED: "muted",
} as const;

/** Corrective action requests, newest first (ADR-308). */
export async function ScarTable({
  rows,
  orgSlug,
  showSupplier = true,
}: {
  rows: Awaited<ReturnType<typeof listScars>>;
  orgSlug: string;
  showSupplier?: boolean;
}) {
  const [t, format] = await Promise.all([getTranslations("scar"), getFormatter()]);
  if (rows.length === 0) return <EmptyState title={t("empty")} />;
  return (
    <Table label={t("listTitle")}>
      <thead>
        <tr>
          <Th>{t("number")}</Th>
          {showSupplier ? <Th>{t("supplier")}</Th> : null}
          <Th>{t("title")}</Th>
          <Th>{t("dueOn")}</Th>
          <Th>{t("status")}</Th>
        </tr>
      </thead>
      <tbody data-testid="scars">
        {rows.map((s) => (
          <tr key={s.id}>
            <Td>
              <Link
                href={`/o/${orgSlug}/suppliers/corrective-requests/${s.id}`}
                className="ltr-value text-primary font-mono text-xs hover:underline"
              >
                {s.number}
              </Link>
              <span className="text-muted block text-xs">
                {t(`sources.${s.source as "OTHER"}`)}
              </span>
            </Td>
            {showSupplier ? (
              <Td>
                <span className="ltr-value font-mono text-xs">{s.supplier.code}</span>{" "}
                {s.supplier.name}
              </Td>
            ) : null}
            <Td>{s.title}</Td>
            <Td className={s.overdue ? "text-danger whitespace-nowrap" : "whitespace-nowrap"}>
              {format.dateTime(s.responseDueOn, { dateStyle: "medium", timeZone: "UTC" })}
            </Td>
            <Td>
              <Badge tone={TONE[s.status as keyof typeof TONE]}>
                {t(`statuses.${s.status as "OPEN"}`)}
              </Badge>
              {s.overdue ? (
                <span className="ms-1">
                  <Badge tone="danger">{t("overdue")}</Badge>
                </span>
              ) : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
