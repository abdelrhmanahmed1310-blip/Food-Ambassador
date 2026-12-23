import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/primitives";

export async function SpecBadge({ inSpec }: { inSpec: boolean }) {
  const t = await getTranslations("foodSafety");
  return (
    <Badge tone={inSpec ? "success" : "danger"}>{inSpec ? t("inSpec") : t("outOfSpec")}</Badge>
  );
}

export async function NcStatusBadge({
  status,
}: {
  status: "OPEN" | "INVESTIGATING" | "ACTION_PLANNED" | "CLOSED";
}) {
  const t = await getTranslations("foodSafety.ncStatuses");
  return (
    <Badge tone={status === "CLOSED" ? "muted" : status === "OPEN" ? "danger" : "warning"}>
      {t(status)}
    </Badge>
  );
}

export async function SeverityBadge({
  severity,
}: {
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}) {
  const t = await getTranslations("foodSafety.severities");
  return (
    <Badge
      tone={
        severity === "HIGH" || severity === "CRITICAL"
          ? "danger"
          : severity === "MEDIUM"
            ? "warning"
            : "neutral"
      }
    >
      {t(severity)}
    </Badge>
  );
}

/** Risk priority from the severity (ADR-301): P1 critical … P4 low. */
export async function PriorityBadge({
  severity,
}: {
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}) {
  const t = await getTranslations("foodSafety");
  const priority = { CRITICAL: "P1", HIGH: "P2", MEDIUM: "P3", LOW: "P4" }[severity];
  return (
    <Badge
      tone={
        severity === "HIGH" || severity === "CRITICAL"
          ? "danger"
          : severity === "MEDIUM"
            ? "warning"
            : "neutral"
      }
    >
      {t("priorityLabel", { priority, severity: t(`severities.${severity}`) })}
    </Badge>
  );
}

/** Past the time to respond or to resolve (ADR-301); nothing while on time. */
export async function ResponseBadge({
  response,
}: {
  response: { responseLate: boolean; resolveLate: boolean };
}) {
  const t = await getTranslations("foodSafety");
  if (response.resolveLate) return <Badge tone="danger">{t("resolveLate")}</Badge>;
  if (response.responseLate) return <Badge tone="danger">{t("responseLate")}</Badge>;
  return null;
}
