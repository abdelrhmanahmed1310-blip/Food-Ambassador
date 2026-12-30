import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ConfirmActionButton } from "@/components/forms/confirm-button";
import { SingleTextForm } from "@/components/foodsafety/forms";
import {
  LabelRuleForm,
  LinkRequirementForm,
  RequirementForm,
  VerifyRequirementForm,
} from "@/components/foodsafety/requirement-forms";
import { Alert, Badge, Card, DescriptionList, PageHeader } from "@/components/ui/primitives";
import { isUuid } from "@/lib/uuid";
import { listLabelRules } from "@/modules/foodsafety/label-checks";
import { getRequirement, linkOptions } from "@/modules/foodsafety/requirements";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { notFoundOnAppError } from "@/server/actions/not-found";
import {
  addLabelRuleAction,
  linkRequirementAction,
  removeLabelRuleAction,
  retireRequirementAction,
  unlinkRequirementAction,
  updateRequirementAction,
  verifyRequirementAction,
} from "../../requirement-actions";

const STATE_TONE = {
  DRAFT: "warning",
  VERIFIED: "success",
  REVIEW_DUE: "danger",
  RETIRED: "muted",
} as const;

/** One regulatory requirement: its source, its verification and the controls that address it (ADR-310). */
export default async function RequirementPage({
  params,
}: PageProps<"/o/[orgSlug]/food-safety/requirements/[requirementId]">) {
  const { orgSlug, requirementId } = await params;
  if (!isUuid(requirementId)) notFound();
  const ctx = await requireTenant(orgSlug);
  const {
    requirement: r,
    state,
    links,
    names,
    can,
  } = await notFoundOnAppError(getRequirement(ctx, requirementId));
  const labelling = r.category === "LABELLING" || r.category === "ALLERGENS";
  const [t, tl, tn, format, options, rules] = await Promise.all([
    getTranslations("requirements"),
    getTranslations("labelChecks"),
    getTranslations("nutrition.nutrients"),
    getFormatter(),
    can.link ? linkOptions(ctx) : Promise.resolve([]),
    labelling ? listLabelRules(ctx, r.id) : Promise.resolve([]),
  ]);
  const day = (d: Date | null) =>
    d ? format.dateTime(d, { dateStyle: "medium", timeZone: "UTC" }) : "—";
  const base = `/o/${orgSlug}`;
  return (
    <>
      <PageHeader
        title={`${r.code} — ${r.title}`}
        description={`${r.jurisdiction} · ${r.authority} · ${t(`categories.${r.category as "OTHER"}`)}`}
        actions={<Badge tone={STATE_TONE[state]}>{t(`states.${state}`)}</Badge>}
      />
      <div className="space-y-6">
        {state === "DRAFT" ? <Alert tone="info">{t("draftNotice")}</Alert> : null}
        {state === "REVIEW_DUE" ? <Alert tone="error">{t("reviewDueNotice")}</Alert> : null}
        <Card>
          <DescriptionList
            items={[
              {
                label: t("requirementText"),
                value: <span className="whitespace-pre-line">{r.requirementText}</span>,
              },
              {
                label: t("source"),
                value: (
                  <span data-testid="requirement-source">
                    {r.sourceTitle}, {r.sourceReference}
                    {r.sourceIssuedOn ? ` (${day(r.sourceIssuedOn)})` : ""}
                    {r.sourceUrl ? (
                      <a
                        href={r.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary ms-2 hover:underline"
                      >
                        {t("openSource")}
                      </a>
                    ) : null}
                  </span>
                ),
              },
              {
                label: t("effectiveOn"),
                value: <span data-testid="requirement-effective">{day(r.effectiveOn) ?? "—"}</span>,
              },
              {
                label: t("limitations"),
                value: (
                  <span className="whitespace-pre-line" data-testid="requirement-limitations">
                    {r.limitations ?? t("noLimitations")}
                  </span>
                ),
              },
              { label: t("enteredBy"), value: names.enteredBy ?? "—" },
              {
                label: t("verification"),
                value: r.verifiedAt
                  ? t("verifiedLine", {
                      name: names.verifiedBy ?? "—",
                      at: day(r.verifiedAt),
                      due: day(r.reviewDueOn),
                    })
                  : t("notVerified"),
              },
              ...(r.verificationNote
                ? [{ label: t("verificationNote"), value: r.verificationNote }]
                : []),
              ...(r.retiredReason ? [{ label: t("retiredReason"), value: r.retiredReason }] : []),
            ]}
          />
        </Card>
        <Card title={t("controlsTitle")}>
          {links.length === 0 ? (
            <p className="text-muted text-sm">{t("noControlHint")}</p>
          ) : (
            <ul className="divide-border divide-y text-sm" data-testid="requirement-links">
              {links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="text-muted me-2 text-xs">
                      {t(`linkTypes.${l.entityType as "FS_DOCUMENT"}`)}
                    </span>
                    {l.target ? (
                      <Link
                        href={`${base}/${l.target.href}`}
                        className="text-primary hover:underline"
                      >
                        {l.target.label}
                      </Link>
                    ) : (
                      t("removedRecord")
                    )}
                  </span>
                  {can.link ? (
                    <ConfirmActionButton
                      action={unlinkRequirementAction.bind(null, orgSlug, r.id, l.id)}
                      label={t("unlink")}
                      variant="secondary"
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {can.link && options.length ? (
            <div className="mt-4">
              <LinkRequirementForm
                action={linkRequirementAction.bind(null, orgSlug, r.id)}
                options={options}
              />
            </div>
          ) : null}
        </Card>
        {labelling ? (
          <Card title={tl("title")}>
            <p className="text-muted mb-3 text-sm">{tl("hint")}</p>
            {rules.length === 0 ? (
              <p className="text-muted text-sm">{tl("none")}</p>
            ) : (
              <ul className="divide-border divide-y text-sm" data-testid="label-rules">
                {rules.map((rule) => (
                  <li
                    key={rule.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span>
                      {tl(`kinds.${rule.kind as "ARABIC_NAME"}`)}
                      {rule.nutrient ? `: ${tn(rule.nutrient as "salt")}` : ""}
                    </span>
                    {can.edit ? (
                      <ConfirmActionButton
                        action={removeLabelRuleAction.bind(null, orgSlug, rule.id)}
                        label={tl("remove")}
                        variant="secondary"
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {can.edit ? (
              <div className="mt-4">
                <LabelRuleForm action={addLabelRuleAction.bind(null, orgSlug, r.id)} />
              </div>
            ) : null}
          </Card>
        ) : null}
        {can.edit && (state === "DRAFT" || state === "REVIEW_DUE") ? (
          <Card title={t("verifyTitle")}>
            {can.verify ? (
              <VerifyRequirementForm
                action={verifyRequirementAction.bind(null, orgSlug, r.id)}
                dueDefault={addDays(businessDate(ctx.timeZone), 365)}
              />
            ) : (
              <Alert tone="info">{t("verifyByOther")}</Alert>
            )}
          </Card>
        ) : null}
        {can.edit ? (
          <Card title={t("editTitle")}>
            <RequirementForm
              action={updateRequirementAction.bind(null, orgSlug, r.id)}
              submitLabel={t("save")}
              editing
              defaults={{
                code: r.code,
                jurisdiction: r.jurisdiction,
                authority: r.authority,
                category: r.category,
                title: r.title,
                requirementText: r.requirementText,
                sourceTitle: r.sourceTitle,
                sourceReference: r.sourceReference,
                sourceUrl: r.sourceUrl ?? "",
                sourceIssuedOn: r.sourceIssuedOn?.toISOString().slice(0, 10) ?? "",
                effectiveOn: r.effectiveOn?.toISOString().slice(0, 10) ?? "",
                limitations: r.limitations ?? "",
              }}
            />
            <div className="mt-6 max-w-md">
              <SingleTextForm
                action={retireRequirementAction.bind(null, orgSlug, r.id)}
                name="reason"
                label={t("retiredReason")}
                submitLabel={t("retire")}
                variant="danger"
              />
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
