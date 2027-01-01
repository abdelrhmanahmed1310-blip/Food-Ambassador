import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ActionForm, CheckboxField, SelectField, TextField } from "@/components/forms/fields";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { ROLE_KEYS } from "@/modules/agents/roles";
import { AGENT_KINDS } from "@/modules/agents/rules";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { RISKS, SOURCES } from "@/modules/recommendations/rules";
import { canPropose, listRecommendations, memberChoices } from "@/modules/recommendations/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { createRecommendationAction } from "./actions";

const RISK_TONE = {
  LOW: "neutral",
  MEDIUM: "warning",
  HIGH: "danger",
  CRITICAL: "danger",
} as const;

/** Recommendations in the brief's standard form (ADR-323). */
export default async function RecommendationsPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/recommendations">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canPropose(ctx)) notFound();
  const sp = await searchParams;
  const q = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  };
  const [t, ta, tc, tr, list, members] = await Promise.all([
    getTranslations("recommendations"),
    getTranslations("agents"),
    getTranslations("common"),
    getTranslations("agentRoles"),
    listRecommendations(ctx),
    memberChoices(ctx),
  ]);
  const source = (SOURCES as readonly string[]).includes(q("source")) ? q("source") : "MANUAL";
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Card title={t("listTitle")}>
          {list.length === 0 ? (
            <EmptyState title={t("empty")} hint={t("emptyHint")} />
          ) : (
            <Table label={t("listTitle")}>
              <thead>
                <tr>
                  <Th>{t("number")}</Th>
                  <Th>{t("issue")}</Th>
                  <Th>{t("risk")}</Th>
                  <Th>{t("stage")}</Th>
                  <Th>{t("dueOn")}</Th>
                </tr>
              </thead>
              <tbody data-testid="recommendation-list">
                {list.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      <Link
                        href={`/o/${orgSlug}/recommendations/${r.id}`}
                        className="text-primary hover:underline"
                      >
                        {r.number}
                      </Link>
                    </Td>
                    <Td>{r.issue}</Td>
                    <Td>
                      <Badge tone={RISK_TONE[r.risk as "LOW"]}>
                        {t(`risks.${r.risk as "LOW"}`)}
                      </Badge>
                    </Td>
                    <Td>{t(`stages.${r.stage}`)}</Td>
                    <Td>
                      {r.dueOn}
                      {r.overdue ? (
                        <span className="ms-2">
                          <Badge tone="danger">{t("overdue")}</Badge>
                        </span>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <Card title={t("newTitle")}>
          <p className="text-muted mb-3 text-xs">{t("newHint")}</p>
          <ActionForm
            action={createRecommendationAction.bind(null, orgSlug)}
            submitLabel={t("create")}
            className="grid gap-3 sm:grid-cols-2"
          >
            <input type="hidden" name="source" value={source} />
            <input type="hidden" name="sourceRef" value={q("sourceRef")} />
            <div className="sm:col-span-2">
              <TextField name="issue" label={t("issue")} defaultValue={q("issue")} />
            </div>
            <div className="sm:col-span-2">
              <TextField
                name="evidence"
                label={t("evidence")}
                hint={t("evidenceHint")}
                defaultValue={q("evidence")}
              />
            </div>
            <TextField
              name="evidenceLabel"
              label={t("evidenceLabel")}
              defaultValue={q("evidenceLabel")}
              optionalLabel={tc("optional")}
            />
            <TextField
              name="evidencePath"
              label={t("evidencePath")}
              hint={t("evidencePathHint")}
              defaultValue={q("evidencePath")}
              dir="ltr"
              optionalLabel={tc("optional")}
            />
            <div className="sm:col-span-2">
              <TextField name="businessImpact" label={t("businessImpact")} />
            </div>
            <SelectField
              name="risk"
              label={t("risk")}
              options={RISKS.map((r) => ({ value: r, label: t(`risks.${r}`) }))}
              defaultValue="MEDIUM"
            />
            <TextField name="rootCause" label={t("rootCause")} optionalLabel={tc("optional")} />
            <div className="sm:col-span-2">
              <CheckboxField
                name="rootCauseHypothesis"
                label={t("rootCauseHypothesis")}
                defaultChecked
              />
            </div>
            <div className="sm:col-span-2">
              <TextField name="action" label={t("action")} defaultValue={q("action")} />
            </div>
            <SelectField
              name="ownerUserId"
              label={t("ownerUser")}
              placeholder={t("noOwner")}
              options={members.map((m) => ({ value: m.id, label: m.name }))}
            />
            <SelectField
              name="ownerAgent"
              label={t("ownerAgent")}
              placeholder={t("noAgent")}
              options={AGENT_KINDS.map((k) => ({ value: k, label: ta(`kinds.${k}.name`) }))}
              defaultValue={q("ownerAgent")}
            />
            <SelectField
              name="ownerRole"
              label={t("ownerRole")}
              placeholder={t("noRole")}
              options={ROLE_KEYS.map((k) => ({ value: k, label: tr(`roles.${k}.name`) }))}
              defaultValue={q("ownerRole")}
            />
            <TextField
              name="dueOn"
              type="date"
              label={t("dueOn")}
              defaultValue={addDays(businessDate(ctx.timeZone), 30)}
            />
            <TextField name="resources" label={t("resources")} optionalLabel={tc("optional")} />
            <TextField
              name="estimatedBenefit"
              label={t("estimatedBenefit")}
              inputMode="decimal"
              dir="ltr"
              optionalLabel={tc("optional")}
            />
            <TextField
              name="currency"
              label={t("currency")}
              defaultValue={ctx.baseCurrency}
              dir="ltr"
              optionalLabel={tc("optional")}
            />
            <div className="sm:col-span-2">
              <TextField name="successKpi" label={t("successKpi")} hint={t("successKpiHint")} />
            </div>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
