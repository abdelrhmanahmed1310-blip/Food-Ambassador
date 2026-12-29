import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Alert, Badge, Card, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { buttonClass, inputClass } from "@/components/ui/styles";
import { CATEGORIES } from "@/modules/foodsafety/requirement-rules";
import {
  actionOwners,
  canSeeRegulatoryCenter,
  defaultDueOn,
  regulatoryCenter,
} from "@/modules/foodsafety/regulatory-center";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { closeComplianceActionAction, createComplianceActionAction } from "../regulatory-actions";

const CHANGE_KINDS = [
  "created",
  "updated",
  "verified",
  "retired",
  "linked",
  "unlinked",
  "label_check_added",
  "label_check_removed",
];
const STATE_TONE = {
  VERIFIED: "success",
  REVIEW_DUE: "warning",
  DRAFT: "muted",
  RETIRED: "muted",
} as const;

/** Regulatory Intelligence Center (ADR-317): scope, coverage, search, gaps and the action plan. */
export default async function RegulatoryCenterPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/food-safety/regulatory">) {
  const { orgSlug } = await params;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeRegulatoryCenter(ctx)) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const [t, tr, format, center, owners] = await Promise.all([
    getTranslations("regulatory"),
    getTranslations("requirements"),
    getFormatter(),
    regulatoryCenter(ctx, {
      q: one(sp.q),
      jurisdiction: one(sp.jurisdiction),
      category: one(sp.category),
      state: one(sp.state),
    }),
    actionOwners(ctx),
  ]);
  const base = `/o/${orgSlug}`;
  const date = (d: string) =>
    format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const due = defaultDueOn(ctx);
  const stateLabel = (s: string) => t(`states.${s as "VERIFIED"}`);
  const gapTitle = (g: (typeof center.gaps)[number]) =>
    g.requirement
      ? t(`gapTitles.${g.gap}`, {
          code: g.requirement.code,
          title: g.requirement.title,
          count: g.count ?? 0,
        })
      : t(`gapTitles.${g.gap}`, { jurisdiction: g.jurisdiction, code: "", title: "", count: 0 });
  const ownerOptions = [
    { value: "", label: t("noOwner") },
    ...owners.map((o) => ({ value: o.id, label: o.name })),
  ];
  return (
    <>
      <PageHeader title={t("title")} description={t("intro")} />
      <div className="space-y-6">
        <Alert tone="info">
          <span data-testid="regulatory-notice">{t("notice")}</span>
        </Alert>

        <Card title={t("scopeTitle")}>
          <p className="text-muted mb-3 text-xs">{t("scopeHint")}</p>
          {center.coverage.length === 0 ? (
            <p className="text-muted text-sm" data-testid="regulatory-no-scope">
              {t("noScope")}
            </p>
          ) : (
            <Table label={t("scopeTitle")}>
              <thead>
                <tr>
                  <Th>{t("jurisdiction")}</Th>
                  <Th>{t("states.VERIFIED")}</Th>
                  <Th>{t("states.REVIEW_DUE")}</Th>
                  <Th>{t("states.DRAFT")}</Th>
                </tr>
              </thead>
              <tbody data-testid="regulatory-coverage">
                {center.coverage.map((c) => (
                  <tr key={c.jurisdiction}>
                    <Td>
                      {c.jurisdiction}
                      {c.inScope ? (
                        <span className="ms-2">
                          <Badge tone="neutral">{t("inScope")}</Badge>
                        </span>
                      ) : null}
                    </Td>
                    <Td className="tabular-nums">{c.verified}</Td>
                    <Td className="tabular-nums">{c.reviewDue}</Td>
                    <Td className="tabular-nums">{c.drafts}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <Card title={t("searchTitle")}>
          <form method="get" className="mb-4 grid gap-3 sm:grid-cols-5" role="search">
            <input
              name="q"
              defaultValue={center.search.q}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className={`${inputClass} sm:col-span-2`}
            />
            <select
              name="jurisdiction"
              defaultValue={center.search.jurisdiction}
              aria-label={t("jurisdiction")}
              className={inputClass}
            >
              <option value="">{t("anyJurisdiction")}</option>
              {center.coverage.map((c) => (
                <option key={c.jurisdiction} value={c.jurisdiction}>
                  {c.jurisdiction}
                </option>
              ))}
            </select>
            <select
              name="category"
              defaultValue={center.search.category}
              aria-label={tr("category")}
              className={inputClass}
            >
              <option value="">{t("anyCategory")}</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {tr(`categories.${c}`)}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <select
                name="state"
                defaultValue={center.search.state}
                aria-label={t("state")}
                className={inputClass}
              >
                <option value="">{t("anyState")}</option>
                {(["VERIFIED", "REVIEW_DUE", "DRAFT"] as const).map((s) => (
                  <option key={s} value={s}>
                    {stateLabel(s)}
                  </option>
                ))}
              </select>
              <button type="submit" className={buttonClass("secondary")}>
                {t("search")}
              </button>
            </div>
          </form>
          {center.results.length === 0 ? (
            <p className="text-muted text-sm">{t("noResults")}</p>
          ) : (
            <ul className="divide-border divide-y" data-testid="regulatory-results">
              {center.results.map((r) => (
                <li key={r.id} className="space-y-1 py-3 text-sm">
                  <p>
                    <Link
                      href={`${base}/food-safety/requirements/${r.id}`}
                      className="text-primary font-medium hover:underline"
                    >
                      {r.code} — {r.title}
                    </Link>
                    <span className="ms-2">
                      <Badge tone={STATE_TONE[r.state]}>{stateLabel(r.state)}</Badge>
                    </span>
                  </p>
                  <p className="text-muted text-xs">
                    {t("resultMeta", {
                      jurisdiction: r.jurisdiction,
                      authority: r.authority,
                      source: `${r.sourceTitle}, ${r.sourceReference}`,
                      effective: r.effectiveOn ? date(r.effectiveOn) : t("notStated"),
                      verified: r.verifiedOn ? date(r.verifiedOn) : t("notVerified"),
                    })}
                  </p>
                  <p className="text-muted text-xs">
                    {t("limitations")}: {r.limitations ?? t("noLimitations")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("gapsTitle")}>
          <p className="text-muted mb-3 text-xs">{t("gapsHint")}</p>
          {center.gaps.length === 0 ? (
            <p className="text-muted text-sm">{t("noGaps")}</p>
          ) : (
            <ul className="space-y-4" data-testid="regulatory-gaps">
              {center.gaps.slice(0, 25).map((g) => (
                <li
                  key={`${g.gap}-${g.jurisdiction}-${g.requirement?.id ?? ""}`}
                  className="border-border rounded-lg border p-3 text-sm"
                  data-testid={`gap-${g.gap}`}
                >
                  <p className="font-medium">
                    {g.requirement ? (
                      <Link
                        href={`${base}/food-safety/requirements/${g.requirement.id}`}
                        className="text-primary hover:underline"
                      >
                        {gapTitle(g)}
                      </Link>
                    ) : (
                      gapTitle(g)
                    )}
                  </p>
                  <p className="text-muted text-xs">
                    {t(`gaps.${g.gap}`)} · {g.jurisdiction}
                  </p>
                  {g.action ? (
                    <p className="text-muted mt-1 text-xs">{t("inPlan")}</p>
                  ) : center.can.manage ? (
                    <div className="mt-2">
                      <ActionForm
                        action={createComplianceActionAction.bind(null, orgSlug)}
                        submitLabel={t("addToPlan")}
                        submitVariant="secondary"
                        className="grid gap-2 sm:grid-cols-4"
                      >
                        <input type="hidden" name="gap" value={g.gap} />
                        <input type="hidden" name="jurisdiction" value={g.jurisdiction} />
                        <input type="hidden" name="requirementId" value={g.requirement?.id ?? ""} />
                        <div className="sm:col-span-2">
                          <TextField
                            name="title"
                            label={t("actionTitle")}
                            defaultValue={t(`suggestions.${g.gap}`, {
                              jurisdiction: g.jurisdiction,
                              code: g.requirement?.code ?? "",
                            })}
                          />
                        </div>
                        <SelectField
                          name="ownerUserId"
                          label={t("owner")}
                          options={ownerOptions}
                          defaultValue=""
                        />
                        <TextField name="dueOn" type="date" label={t("dueOn")} defaultValue={due} />
                      </ActionForm>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("planTitle")}>
          {center.actions.length === 0 ? (
            <p className="text-muted text-sm">{t("noActions")}</p>
          ) : (
            <ul className="space-y-3" data-testid="regulatory-actions">
              {center.actions.map((a) => (
                <li key={a.id} className="border-border rounded-lg border p-3 text-sm">
                  <p className="font-medium">
                    {a.title}
                    <span className="ms-2">
                      {a.status === "OPEN" ? (
                        a.overdue ? (
                          <Badge tone="danger">{t("overdue")}</Badge>
                        ) : (
                          <Badge tone="neutral">{t("actionStatus.OPEN")}</Badge>
                        )
                      ) : (
                        <Badge tone={a.status === "DONE" ? "success" : "muted"}>
                          {t(`actionStatus.${a.status as "DONE"}`)}
                        </Badge>
                      )}
                    </span>
                  </p>
                  <p className="text-muted text-xs">
                    {t("actionMeta", {
                      gap: t(`gaps.${a.gap as "OTHER"}`),
                      jurisdiction: a.jurisdiction,
                      owner: a.owner ?? t("noOwner"),
                      due: date(a.dueOn),
                    })}
                    {a.requirement ? ` · ${a.requirement.code}` : ""}
                  </p>
                  {a.outcomeNote ? (
                    <p className="text-muted mt-1 text-xs">{a.outcomeNote}</p>
                  ) : null}
                  {a.status === "OPEN" && center.can.manage ? (
                    <div className="mt-2">
                      <ActionForm
                        action={closeComplianceActionAction.bind(null, orgSlug, a.id)}
                        submitLabel={t("closeAction")}
                        submitVariant="secondary"
                        className="grid gap-2 sm:grid-cols-3"
                      >
                        <SelectField
                          name="outcome"
                          label={t("outcome")}
                          options={[
                            { value: "DONE", label: t("actionStatus.DONE") },
                            { value: "CANCELLED", label: t("actionStatus.CANCELLED") },
                          ]}
                          defaultValue="DONE"
                        />
                        <div className="sm:col-span-2">
                          <TextField name="note" label={t("outcomeNote")} />
                        </div>
                      </ActionForm>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("changesTitle")}>
          {center.changes.length === 0 ? (
            <p className="text-muted text-sm">{t("noChanges")}</p>
          ) : (
            <ul className="space-y-1 text-sm" data-testid="regulatory-changes">
              {center.changes.map((c) => (
                <li key={c.id}>
                  {format.dateTime(c.at, {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: ctx.timeZone,
                  })}
                  {" · "}
                  {t(
                    `changeKinds.${(CHANGE_KINDS.includes(c.action) ? c.action : "other") as "created"}`,
                  )}{" "}
                  {c.code ?? ""}
                  {c.by ? <span className="text-muted"> · {c.by}</span> : null}
                </li>
              ))}
            </ul>
          )}
          <p className="text-muted mt-3 text-xs">{t("feedNotice")}</p>
        </Card>
      </div>
    </>
  );
}
