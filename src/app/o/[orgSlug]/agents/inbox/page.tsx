import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ActionForm, SelectField, TextField } from "@/components/forms/fields";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui/primitives";
import { activityBranches } from "@/modules/agents/activity";
import { AGENT_KINDS, PROPOSAL_KINDS, REJECTION_REASONS } from "@/modules/agents/rules";
import { APPROVE_LABEL } from "@/modules/agents/approve-labels";
import { duplicateUse } from "@/modules/agents/duplicates";
import { hasPermission } from "@/modules/access/authorize";
import { SNOOZE_DAYS, SNOOZE_MAX_DAYS } from "@/modules/agents/snooze";
import { addDays, businessDate } from "@/modules/inventory/rules";
import { inboxViewQuery, listInboxViews } from "@/modules/agents/inbox-views";
import {
  agentControls,
  canSeeAgents,
  canSeeKind,
  listProposals,
  mentionableFor,
} from "@/modules/agents/service";
import { requireTenant } from "@/modules/tenancy/require-tenant";
import { pausedLines } from "@/modules/agents/line-drops";
import {
  archiveDuplicatesAction,
  commentAction,
  decideProposalAction,
  decideProposalsAction,
  stopActionsAction,
  assignProposalAction,
  snoozeProposalAction,
  saveInboxViewAction,
  deleteInboxViewAction,
  dropLineAction,
  liftLinePauseAction,
  liftPauseAction,
  stopActionAction,
} from "../actions";

const STATUSES = ["OPEN", "SCHEDULED", "APPROVED", "REJECTED", "SUPERSEDED", "EXPIRED"] as const;

type Detail = {
  orderNumber?: string;
  supplier?: string;
  warehouse?: string;
  total?: string;
  currency?: string;
  lines?:
    number | Array<{ sku: string; name: string; quantity: string; unit: string; price: string }>;
};

/** A credit request for an invoice exception (ADR-142). */
type CreditDetail = {
  invoiceNumber: string;
  supplierInvoiceNo: string;
  total: string;
  currency: string;
  lines: Array<{
    lineNo: number;
    sku: string | null;
    reason: "PRICE" | "QUANTITY";
    amount: string;
    invoicedPrice: string;
    orderedPrice: string | null;
  }>;
};
type NcDetail = {
  branch: string;
  severity: string;
  reason: "EXPIRED_STOCK" | "CALIBRATION_OVERDUE";
  sku?: string;
  lot?: string;
  expiredOn?: string;
  warehouses?: string;
  quantity?: string;
  equipment?: string;
  equipmentName?: string;
  nonConformanceId?: string;
  nonConformance?: string;
};
type PriceDetail = {
  dish: string;
  costPerPortion: string;
  price: string;
  newPrice: string;
  foodCostPercent: string;
  newFoodCostPercent: string;
  targetPercent: string;
  effectiveInDays: number;
  currency: string;
  effectiveFrom?: string;
};

/** What the agents propose, for a person to approve or reject (ADR-140). */
export default async function AgentInboxPage({
  params,
  searchParams,
}: PageProps<"/o/[orgSlug]/agents/inbox">) {
  const { orgSlug } = await params;
  const sp = await searchParams;
  const ctx = await requireTenant(orgSlug);
  if (!canSeeAgents(ctx)) notFound();
  const base = `/o/${orgSlug}`;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const [t, format, locale, data, paused, branches, views] = await Promise.all([
    getTranslations("agents"),
    getFormatter(),
    getLocale(),
    listProposals(ctx, {
      status: typeof sp.status === "string" ? sp.status : undefined,
      snoozed: sp.snoozed === "1",
      agent: str(sp.agent),
      kind: str(sp.kind),
      branch: str(sp.branch),
      mine: sp.mine === "1",
    }),
    pausedLines(ctx),
    activityBranches(ctx),
    listInboxViews(ctx),
  ]);
  // The filters in force (ADR-222), carried by the status tabs and after bulk actions.
  const fq = new URLSearchParams(
    Object.entries(data.filter).flatMap(([k, v]) => (v ? [[k, v === true ? "1" : String(v)]] : [])),
  ).toString();
  const withFilters = (q: string) => `${base}/agents/inbox?${q}${fq ? `&${fq}` : ""}`;
  const kinds = AGENT_KINDS.filter((k) => canSeeKind(ctx, k));
  const field = "border-border bg-surface rounded-md border px-3 py-2";
  // Quick notes (ADR-198): the organization's own, else the built-in ones.
  const { noteTemplates } = await agentControls(ctx);
  const quickNotes = (
    noteTemplates.length ? noteTemplates : [t("noteDefault1"), t("noteDefault2"), t("noteDefault3")]
  ).map((n) => ({ value: n, label: n }));
  // Who a note may ask to look (ADR-196), for the proposals still to decide.
  const mentionable = await mentionableFor(
    ctx,
    data.items.filter((p) => p.status === "OPEN" || p.status === "SCHEDULED").map((p) => p.id),
  );
  // What each likely duplicate is still used for (ADR-250), for whoever keeps the catalog.
  const dupUse = new Map<string, Awaited<ReturnType<typeof duplicateUse>>>();
  if (hasPermission(ctx.grants, "catalog.manage"))
    for (const p of data.items.filter((x) => x.kind === "DATA_FIX"))
      dupUse.set(
        p.id,
        await duplicateUse(
          ctx,
          (
            ((p.detail as { products?: unknown }).products as Array<{ id: string }> | undefined) ??
            []
          ).map((x) => x.id),
        ),
      );
  const reasonOptions = REJECTION_REASONS.map((r) => ({
    value: r,
    label: t(`rejectionReasons.${r}`),
  }));
  // Kinds with two or more open proposals can be decided together (ADR-219).
  const openKinds = data.items.filter((p) => p.status === "OPEN").map((p) => p.kind);
  const bulkKinds = [...new Set(openKinds)].filter(
    (k) => openKinds.filter((x) => x === k).length > 1,
  );
  // Teammates who could decide every open proposal of a kind shown: those
  // several can be handed to together (ADR-226).
  const teammatesOf = (kind: string) => {
    const lists = data.items
      .filter((p) => p.status === "OPEN" && p.kind === kind)
      .map((p) => mentionable.get(p.id) ?? []);
    if (lists.length === 0) return [];
    return lists[0].filter((m) => lists.every((l) => l.some((x) => x.userId === m.userId)));
  };
  // Two or more scheduled actions can be stopped together (ADR-220).
  const bulkStop = data.items.filter((p) => p.status === "SCHEDULED").length > 1;
  const now = new Date();
  const today = businessDate(ctx.timeZone, now);
  return (
    <>
      <PageHeader
        title={t("inboxTitle")}
        description={t("inboxIntro")}
        actions={
          <>
            {/* The view as a file (ADR-240): this status, snoozed list and filters. */}
            <a
              href={`${base}/agents/inbox/export?status=${data.status}${data.snoozed ? "&snoozed=1" : ""}${fq ? `&${fq}` : ""}`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceCsv")}
            </a>
            <a
              href={`${base}/agents/inbox/export?status=${data.status}${data.snoozed ? "&snoozed=1" : ""}${fq ? `&${fq}` : ""}&format=xlsx`}
              className="text-primary text-sm hover:underline"
            >
              {t("performanceXlsx")}
            </a>
          </>
        }
      />
      {paused.length ? (
        <Card title={t("pausedTitle")}>
          <ul className="divide-border divide-y text-sm" data-testid="paused-lines">
            {paused.map((x) => (
              <li
                key={`${x.warehouseId}:${x.productId}`}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span>
                  <span className="ltr-value font-mono text-xs">{x.warehouse}</span> ·{" "}
                  <span className="ltr-value font-mono text-xs">{x.sku}</span> — {x.name} ·{" "}
                  {t("pausedUntil", {
                    date: format.dateTime(x.until, { dateStyle: "medium", timeZone: ctx.timeZone }),
                  })}
                </span>
                <ActionForm
                  action={liftLinePauseAction.bind(null, orgSlug, x.warehouseId, x.productId)}
                  submitLabel={t("liftPause")}
                  pendingLabel={t("saving")}
                  submitVariant="secondary"
                >
                  <span />
                </ActionForm>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {typeof sp.decided === "string" ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success mb-4 rounded-md border px-3 py-2 text-sm"
          data-testid="bulk-outcome"
        >
          {t(sp.decision === "REJECT" ? "bulkRejected" : "bulkApproved", {
            count: Number(sp.decided) || 0,
          })}
          {Number(sp.failed) > 0 ? ` ${t("bulkFailed", { count: Number(sp.failed) })}` : null}
        </p>
      ) : null}
      {typeof sp.snoozedMany === "string" ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success mb-4 rounded-md border px-3 py-2 text-sm"
          data-testid="bulk-outcome"
        >
          {t("bulkSnoozed", { count: Number(sp.snoozedMany) || 0 })}
          {Number(sp.failed) > 0 ? ` ${t("bulkFailed", { count: Number(sp.failed) })}` : null}
        </p>
      ) : null}
      {typeof sp.handed === "string" ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success mb-4 rounded-md border px-3 py-2 text-sm"
          data-testid="bulk-outcome"
        >
          {t("bulkHanded", { count: Number(sp.handed) || 0 })}
          {Number(sp.failed) > 0 ? ` ${t("bulkHandFailed", { count: Number(sp.failed) })}` : null}
        </p>
      ) : null}
      {typeof sp.stopped === "string" ? (
        <p
          role="status"
          className="border-success/40 bg-success-surface text-success mb-4 rounded-md border px-3 py-2 text-sm"
          data-testid="bulk-outcome"
        >
          {t("bulkStopped", { count: Number(sp.stopped) || 0 })}
          {Number(sp.failed) > 0 ? ` ${t("bulkStopFailed", { count: Number(sp.failed) })}` : null}
        </p>
      ) : null}
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3" data-testid="inbox-filter">
        <input type="hidden" name="status" value={data.status} />
        {data.snoozed ? <input type="hidden" name="snoozed" value="1" /> : null}
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t("agent")}</span>
          <select name="agent" defaultValue={data.filter.agent ?? ""} className={field}>
            <option value="">{t("activityAll")}</option>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {t(`kinds.${k}.name`)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t("inboxKind")}</span>
          <select name="kind" defaultValue={data.filter.kind ?? ""} className={field}>
            <option value="">{t("activityAll")}</option>
            {PROPOSAL_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`proposalKinds.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {branches.length > 1 ? (
          <label className="text-sm">
            <span className="mb-1 block font-medium">{t("activityBranch")}</span>
            <select name="branch" defaultValue={data.filter.branch ?? ""} className={field}>
              <option value="">{t("activityAll")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex items-center gap-2 py-2 text-sm">
          <input type="checkbox" name="mine" value="1" defaultChecked={data.filter.mine} />
          {t("inboxForMe")}
        </label>
        <button
          type="submit"
          className="border-border hover:bg-surface-muted rounded-md border px-3 py-2 text-sm"
        >
          {t("activityApply")}
        </button>
        {fq ? (
          <Link
            href={`${base}/agents/inbox?status=${data.status}${data.snoozed ? "&snoozed=1" : ""}`}
            className="text-primary py-2 text-sm hover:underline"
          >
            {t("inboxClearFilters")}
          </Link>
        ) : null}
      </form>
      {views.length || fq ? (
        <div className="mb-4 flex flex-wrap items-end gap-3 text-sm" data-testid="inbox-views">
          {views.length ? <span className="text-muted">{t("viewsLabel")}</span> : null}
          {views.map((v) => (
            <span key={v.id} className="flex items-center gap-1" data-testid="inbox-view">
              <Link
                href={`${base}/agents/inbox?${inboxViewQuery(v.filters)}`}
                className="border-border hover:bg-surface-muted rounded-full border px-3 py-1"
              >
                {v.name}
              </Link>
              <ActionForm
                action={deleteInboxViewAction.bind(null, orgSlug, v.id)}
                submitLabel={t("viewDelete", { name: v.name })}
                pendingLabel={t("saving")}
                submitVariant="secondary"
                className="inline"
              >
                <span />
              </ActionForm>
            </span>
          ))}
          {fq ? (
            <ActionForm
              action={saveInboxViewAction.bind(null, orgSlug)}
              submitLabel={t("viewSave")}
              pendingLabel={t("saving")}
              submitVariant="secondary"
              className="flex flex-wrap items-end gap-2"
            >
              <input type="hidden" name="agent" value={data.filter.agent ?? ""} />
              <input type="hidden" name="kind" value={data.filter.kind ?? ""} />
              <input type="hidden" name="branch" value={data.filter.branch ?? ""} />
              <input type="hidden" name="mine" value={data.filter.mine ? "1" : ""} />
              <TextField name="name" label={t("viewName")} />
            </ActionForm>
          ) : null}
        </div>
      ) : null}
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={withFilters(`status=${s}`)}
            aria-current={data.status === s ? "page" : undefined}
            className={`rounded-full border px-3 py-1 ${data.status === s ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}
          >
            {t(`proposalStatus.${s}`)}
          </Link>
        ))}
      </div>
      {data.status === "OPEN" && (data.snoozed || data.snoozedCount > 0) ? (
        <p className="mb-4 text-sm" data-testid="snoozed-link">
          {data.snoozed ? (
            <Link href={withFilters("status=OPEN")} className="text-primary hover:underline">
              {t("snoozedBack")}
            </Link>
          ) : (
            <Link
              href={withFilters("status=OPEN&snoozed=1")}
              className="text-primary hover:underline"
            >
              {t("snoozedShow", { count: data.snoozedCount })}
            </Link>
          )}
        </p>
      ) : null}
      {data.items.length === 0 ? (
        <EmptyState title={t(data.snoozed ? "snoozedEmpty" : "inboxEmpty")} />
      ) : (
        <div className="space-y-4">
          {bulkStop ? (
            <Card title={t("bulkStopTitle")}>
              <ActionForm
                id="bulk-stop"
                action={stopActionsAction.bind(null, orgSlug)}
                submitLabel={t("bulkStopSubmit")}
                pendingLabel={t("saving")}
                submitVariant="secondary"
                className="space-y-3"
              >
                <input type="hidden" name="back" value={fq} />
                <p className="text-muted text-sm">{t("bulkStopIntro")}</p>
              </ActionForm>
            </Card>
          ) : null}
          {bulkKinds.length ? (
            <Card title={t("bulkTitle")}>
              <p className="text-muted mb-3 text-sm">{t("bulkIntro")}</p>
              <div className="space-y-4">
                {bulkKinds.map((k) => (
                  <ActionForm
                    key={k}
                    id={`bulk-${k}`}
                    action={decideProposalsAction.bind(null, orgSlug)}
                    submitLabel={t("bulkSubmit")}
                    pendingLabel={t("saving")}
                    className="flex flex-wrap items-end gap-2"
                  >
                    <input type="hidden" name="back" value={fq} />
                    <p className="w-full text-sm font-medium" data-testid="bulk-kind">
                      {t(`proposalKinds.${k as "REORDER"}`)}
                    </p>
                    <SelectField
                      name="decision"
                      label={t("bulkDecision")}
                      placeholder={t("bulkDecisionPick")}
                      options={[
                        { value: "APPROVE", label: t("bulkApprove") },
                        { value: "REJECT", label: t("reject") },
                        ...(teammatesOf(k).length
                          ? [{ value: "HAND_ON", label: t("bulkHandOn") }]
                          : []),
                        { value: "SNOOZE", label: t("bulkSnooze") },
                      ]}
                    />
                    <SelectField
                      name="snoozeDays"
                      label={t("snoozeFor")}
                      options={SNOOZE_DAYS.map((d) => ({
                        value: String(d),
                        label: t("snoozeDays", { count: d }),
                      }))}
                    />
                    <label className="text-sm">
                      <span className="mb-1 block font-medium">{t("snoozeUntil")}</span>
                      <input
                        type="date"
                        name="snoozeUntil"
                        min={addDays(today, 1)}
                        max={addDays(today, SNOOZE_MAX_DAYS)}
                        className="border-border bg-surface rounded-md border px-3 py-2"
                      />
                    </label>
                    {teammatesOf(k).length ? (
                      <SelectField
                        name="assignee"
                        label={t("assignLabel")}
                        placeholder={t("bulkAssigneePick")}
                        options={teammatesOf(k).map((m) => ({ value: m.userId, label: m.name }))}
                      />
                    ) : null}
                    <SelectField
                      name="reason"
                      label={t("rejectReason")}
                      placeholder={t("rejectReasonPick")}
                      options={reasonOptions}
                    />
                    <TextField name="note" label={t("rejectNote")} />
                  </ActionForm>
                ))}
              </div>
            </Card>
          ) : null}
          {data.items.map((p) => {
            const d = p.detail as Detail;
            return (
              <Card key={p.id} title={p.title}>
                <div className="space-y-3 text-sm" data-testid="proposal">
                  {p.status === "OPEN" && bulkKinds.includes(p.kind) ? (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name="ids"
                        value={p.id}
                        form={`bulk-${p.kind}`}
                        aria-label={t("bulkSelectOne", { title: p.title })}
                      />
                      {t("bulkSelect")}
                    </label>
                  ) : null}
                  {p.status === "SCHEDULED" && bulkStop ? (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name="ids"
                        value={p.id}
                        form="bulk-stop"
                        aria-label={t("bulkSelectOne", { title: p.title })}
                      />
                      {t("bulkStopSelect")}
                    </label>
                  ) : null}
                  <p className="text-muted">
                    {t(`kinds.${p.agent.kind as "REPLENISHMENT"}.name`)} ·{" "}
                    {t(`proposalKinds.${p.kind as "REORDER"}`)} ·{" "}
                    {format.dateTime(p.createdAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: ctx.timeZone,
                    })}{" "}
                    <Badge
                      tone={
                        p.status === "OPEN"
                          ? "warning"
                          : p.status === "APPROVED"
                            ? "success"
                            : "neutral"
                      }
                    >
                      {t(`proposalStatus.${p.status}`)}
                    </Badge>{" "}
                    {p.status === "OPEN" && p.lastRemindedAt ? (
                      <span className="text-muted ms-1 text-xs" data-testid="reminded">
                        {t(p.lastReminderStage === 2 ? "remindedTwice" : "reminded", {
                          when: format.dateTime(p.lastRemindedAt, {
                            dateStyle: "medium",
                            timeStyle: "short",
                            timeZone: ctx.timeZone,
                          }),
                        })}{" "}
                      </span>
                    ) : null}
                    {p.assignedToUserId ? (
                      <Badge tone={p.assignedToUserId === ctx.userId ? "warning" : "neutral"}>
                        {p.assignedToUserId === ctx.userId
                          ? t("assignedYou")
                          : t("assignedTo", { name: data.assignees[p.assignedToUserId] ?? "" })}
                      </Badge>
                    ) : null}
                  </p>
                  {data.outcomes[p.id] ? (
                    <p data-testid="outcome">
                      <Badge
                        tone={
                          data.outcomes[p.id]!.state === "DONE"
                            ? "success"
                            : data.outcomes[p.id]!.state === "STOPPED"
                              ? "danger"
                              : "warning"
                        }
                      >
                        {t(`outcome.${data.outcomes[p.id]!.state}`)}
                      </Badge>{" "}
                      {t(`outcomeStep.${data.outcomes[p.id]!.step}`, {
                        ref: data.outcomes[p.id]!.ref ?? "",
                      })}
                      {data.outcomes[p.id]!.link ? (
                        <>
                          {" "}
                          <Link
                            href={`${base}/${data.outcomes[p.id]!.link}`}
                            className="text-primary hover:underline"
                          >
                            {t("outcomeOpen")}
                          </Link>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  {p.kind === "PURCHASE_ORDER" && p.entityId ? (
                    <p>
                      <Link
                        href={`${base}/purchasing/orders/${p.entityId}`}
                        className="text-primary hover:underline"
                      >
                        {t("draftOrder", { number: d.orderNumber ?? "" })}
                      </Link>{" "}
                      ·{" "}
                      {t("linesTotal", {
                        lines: Number(d.lines ?? 0),
                        total: d.total ?? "",
                        currency: d.currency ?? "",
                      })}
                    </p>
                  ) : null}
                  {p.kind === "CREDIT_REQUEST" ? <CreditRequest p={p} base={base} t={t} /> : null}
                  {p.kind === "RAISE_NC" ? <RaiseNc p={p} base={base} t={t} /> : null}
                  {p.kind === "PRICE_CHANGE" ? <PriceChange p={p} base={base} t={t} /> : null}
                  {p.kind === "RECIPE_CHANGE" ? <RecipeChange p={p} base={base} t={t} /> : null}
                  {p.kind === "TRANSFER" ? <Transfer p={p} base={base} t={t} /> : null}
                  {p.kind === "PRODUCE" ? <Produce p={p} base={base} t={t} /> : null}
                  {p.kind === "AVAILABILITY" ? <Availability p={p} t={t} /> : null}
                  {p.kind === "ROSTER_DRAFT" ? <RosterDraft p={p} t={t} /> : null}
                  {p.kind === "RFQ" ? (
                    <p>
                      {t("rfqLine", {
                        supplier: String((p.detail as { supplier: string }).supplier),
                        items: (
                          p.detail as { lines: Array<{ sku: string; percent: string }> }
                        ).lines
                          .map((l) => `${l.sku} +${l.percent}%`)
                          .join(", "),
                        invite: (p.detail as { invite: Array<{ code: string }> }).invite
                          .map((i) => i.code)
                          .join(", "),
                      })}
                    </p>
                  ) : null}
                  {p.kind === "LEAD_TIME" ? (
                    <p>
                      {t("leadTimeLine", {
                        supplier: String((p.detail as { supplier: string }).supplier),
                        from: String((p.detail as { from: number | null }).from ?? "—"),
                        to: Number((p.detail as { to: number }).to),
                        receipts: Number((p.detail as { receipts: number }).receipts),
                      })}
                    </p>
                  ) : null}
                  {p.kind === "ROSTER_REVIEW" ? <RosterReview p={p} base={base} t={t} /> : null}
                  {p.kind === "HOLD_TILL" && p.entityId ? (
                    <p>
                      <Link
                        href={`${base}/pos/shifts/${p.entityId}`}
                        className="text-primary hover:underline"
                      >
                        {t("holdTillLine", {
                          register: String((p.detail as { register?: string }).register ?? ""),
                          branch: String((p.detail as { branch?: string }).branch ?? ""),
                          since: String((p.detail as { openedOn?: string }).openedOn ?? ""),
                          hours: Number((p.detail as { hoursOpen?: number }).hoursOpen ?? 0),
                        })}
                      </Link>
                    </p>
                  ) : null}
                  {p.kind === "SUPPLIER_SWITCH" ? <SupplierSwitch p={p} base={base} t={t} /> : null}
                  {p.kind === "WIN_BACK_CAMPAIGN" ? <WinBack p={p} base={base} t={t} /> : null}
                  {p.kind === "RELABEL" && p.entityId ? (
                    <p data-testid="relabel">
                      <Link
                        href={`${base}/recipes/${String((p.detail as { recipeId?: string }).recipeId ?? p.entityId)}/nutrition`}
                        className="text-primary hover:underline"
                      >
                        {t("relabelLine", {
                          label: Number((p.detail as { labelNo?: number }).labelNo ?? 0),
                          added: ((p.detail as { added?: string[] }).added ?? []).join(", ") || "—",
                        })}
                      </Link>
                    </p>
                  ) : null}
                  {p.kind === "DATA_FIX" ? (
                    <div className="space-y-1" data-testid="data-fix">
                      <p>{t("dataFixDuplicates")}</p>
                      {dupUse.has(p.id) ? (
                        <ul className="list-disc ps-5" data-testid="duplicate-use">
                          {dupUse.get(p.id)!.map((u) => (
                            <li key={u.id}>
                              <Link
                                href={`${base}/catalog/products/${u.id}`}
                                className="text-primary hover:underline"
                              >
                                <span className="ltr-value font-mono text-xs">{u.sku}</span>{" "}
                                {u.name}
                              </Link>{" "}
                              <span className="text-muted">
                                {u.archived
                                  ? t("mergeArchived")
                                  : u.blocks.length
                                    ? t("mergeInUse", {
                                        uses: u.blocks.map((b) => t(`mergeBlocks.${b}`)).join(", "),
                                      })
                                    : t("mergeFree")}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {dupUse.has(p.id) && p.status === "OPEN" ? (
                        <ActionForm
                          action={archiveDuplicatesAction.bind(null, orgSlug, p.id)}
                          submitLabel={t("mergeSubmit")}
                          pendingLabel={t("saving")}
                          submitVariant="secondary"
                          className="flex flex-wrap items-end gap-2"
                        >
                          <SelectField
                            name="keepId"
                            label={t("mergeKeep")}
                            options={dupUse.get(p.id)!.map((u) => ({
                              value: u.id,
                              label: `${u.sku} — ${u.name}`,
                            }))}
                          />
                        </ActionForm>
                      ) : null}
                      <ul className={dupUse.has(p.id) ? "hidden" : "list-disc ps-5"}>
                        {(
                          ((p.detail as { products?: unknown }).products as
                            Array<{ id: string; sku: string; name: string }> | undefined) ?? []
                        ).map((x) => (
                          <li key={x.id}>
                            <Link
                              href={`${base}/catalog/products/${x.id}`}
                              className="text-primary hover:underline"
                            >
                              <span className="ltr-value font-mono text-xs">{x.sku}</span> {x.name}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {p.kind === "PAYOUT_CLAIM" && p.entityId ? (
                    <div className="space-y-2" data-testid="payout-claim">
                      <p>
                        <Link
                          href={`${base}/pos/delivery/payouts/${p.entityId}`}
                          className="text-primary hover:underline"
                        >
                          {t("payoutClaimLine", {
                            platform: String((p.detail as Record<string, unknown>).platform ?? ""),
                            reference: String(
                              (p.detail as Record<string, unknown>).reference ?? "",
                            ),
                            from: String((p.detail as Record<string, unknown>).from ?? ""),
                            to: String((p.detail as Record<string, unknown>).to ?? ""),
                            total: String((p.detail as Record<string, unknown>).total ?? ""),
                            currency: String((p.detail as Record<string, unknown>).currency ?? ""),
                          })}
                        </Link>
                      </p>
                      <p className="text-muted text-xs">{t("payoutClaimMessage")}</p>
                      <pre className="bg-surface-muted overflow-x-auto rounded-md p-3 text-xs whitespace-pre-wrap">
                        {String((p.detail as Record<string, unknown>).message ?? "")}
                      </pre>
                    </div>
                  ) : null}
                  {p.kind === "FOLLOW_UP" ? (
                    <FollowUp p={p} base={base} t={t} lang={locale === "ar" ? "ar" : "en"} />
                  ) : null}
                  {(p.kind === "REORDER" || p.kind === "PURCHASE_ORDER") &&
                  Array.isArray(d.lines) ? (
                    <ul className="divide-border divide-y">
                      {d.lines.map((l) => (
                        <li key={l.sku} className="space-y-1 py-1">
                          <div className="flex justify-between gap-2">
                            <span>
                              <span className="ltr-value font-mono text-xs">{l.sku}</span> —{" "}
                              {l.name}
                            </span>
                            <span className="ltr-value tabular-nums">
                              {l.quantity} {l.unit} × {l.price}
                            </span>
                          </div>
                          {p.kind === "REORDER" &&
                          p.status === "OPEN" &&
                          Array.isArray(d.lines) &&
                          d.lines.length > 1 ? (
                            <details data-testid={`drop-${l.sku}`}>
                              <summary className="text-primary cursor-pointer text-xs">
                                {t("dropLine")}
                              </summary>
                              <ActionForm
                                action={dropLineAction.bind(null, orgSlug, p.id, l.sku)}
                                submitLabel={t("dropLine")}
                                pendingLabel={t("saving")}
                                submitVariant="secondary"
                                className="flex flex-wrap items-end gap-2 pt-2"
                              >
                                <SelectField
                                  name="reason"
                                  label={t("rejectReason")}
                                  placeholder={t("rejectReasonPick")}
                                  options={reasonOptions}
                                />
                                <TextField name="note" label={t("rejectNote")} />
                              </ActionForm>
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {p.status === "SCHEDULED" && p.scheduledFor ? (
                    <div
                      className="flex flex-wrap items-center gap-3"
                      data-testid="scheduled-action"
                    >
                      <p className="text-warning">
                        {t("scheduledFor", {
                          when: format.dateTime(p.scheduledFor, {
                            dateStyle: "medium",
                            timeStyle: "short",
                            timeZone: ctx.timeZone,
                          }),
                        })}
                      </p>
                      <ActionForm
                        action={stopActionAction.bind(null, orgSlug, p.id)}
                        submitLabel={t("stop")}
                        pendingLabel={t("saving")}
                        submitVariant="secondary"
                      >
                        <span />
                      </ActionForm>
                    </div>
                  ) : null}
                  {p.actedByAgent ? <Badge tone="success">{t("actedByAgent")}</Badge> : null}
                  {p.status === "OPEN" &&
                  typeof (p.detail as { actionError?: unknown }).actionError === "string" ? (
                    <p className="text-danger">
                      {t("actionError", {
                        error: String((p.detail as { actionError: string }).actionError),
                      })}
                    </p>
                  ) : null}
                  {p.status === "OPEN" || p.status === "SCHEDULED" ? (
                    <div className="flex flex-wrap items-start gap-3">
                      <ActionForm
                        action={decideProposalAction.bind(null, orgSlug, p.id, "APPROVE")}
                        submitLabel={t(
                          APPROVE_LABEL[p.kind as keyof typeof APPROVE_LABEL] ?? "approveDraft",
                          {
                            days: Number((p.detail as PriceDetail).effectiveInDays ?? 1),
                          },
                        )}
                        pendingLabel={t("saving")}
                        className="space-y-2"
                      >
                        <span />
                      </ActionForm>
                      <ActionForm
                        action={decideProposalAction.bind(null, orgSlug, p.id, "REJECT")}
                        submitLabel={t("reject")}
                        pendingLabel={t("saving")}
                        submitVariant="secondary"
                        className="flex flex-wrap items-end gap-2"
                      >
                        <SelectField
                          name="reason"
                          label={t("rejectReason")}
                          placeholder={t("rejectReasonPick")}
                          options={reasonOptions}
                        />
                        <TextField name="note" label={t("rejectNote")} />
                      </ActionForm>
                      {p.status === "OPEN" && p.snoozedUntil && p.snoozedUntil > now ? (
                        <ActionForm
                          action={snoozeProposalAction.bind(null, orgSlug, p.id)}
                          submitLabel={t("wakeNow")}
                          pendingLabel={t("saving")}
                          submitVariant="secondary"
                          className="flex flex-wrap items-end gap-2"
                        >
                          <input type="hidden" name="days" value="0" />
                          <p className="text-muted" data-testid="snoozed-until">
                            {t("snoozedUntil", {
                              until: format.dateTime(p.snoozedUntil, {
                                dateStyle: "medium",
                                timeStyle: "short",
                                timeZone: ctx.timeZone,
                              }),
                            })}
                          </p>
                        </ActionForm>
                      ) : p.status === "OPEN" ? (
                        <ActionForm
                          action={snoozeProposalAction.bind(null, orgSlug, p.id)}
                          submitLabel={t("snooze")}
                          pendingLabel={t("saving")}
                          submitVariant="secondary"
                          className="flex flex-wrap items-end gap-2"
                        >
                          <SelectField
                            name="days"
                            label={t("snoozeFor")}
                            options={SNOOZE_DAYS.map((d) => ({
                              value: String(d),
                              label: t("snoozeDays", { count: d }),
                            }))}
                          />
                          <label className="text-sm">
                            <span className="mb-1 block font-medium">{t("snoozeUntil")}</span>
                            <input
                              type="date"
                              name="until"
                              min={addDays(today, 1)}
                              max={addDays(today, SNOOZE_MAX_DAYS)}
                              className="border-border bg-surface rounded-md border px-3 py-2"
                            />
                          </label>
                        </ActionForm>
                      ) : null}
                    </div>
                  ) : p.rejectionReason || p.decisionNote ? (
                    <p className="text-muted">
                      {p.rejectionReason
                        ? t(
                            `rejectionReasons.${p.rejectionReason as (typeof REJECTION_REASONS)[number]}`,
                          )
                        : null}
                      {p.rejectionReason && p.decisionNote ? " — " : null}
                      {p.decisionNote}
                    </p>
                  ) : null}
                  {p.comments.length || p.status === "OPEN" || p.status === "SCHEDULED" ? (
                    <div className="border-border space-y-2 border-t pt-3" data-testid="comments">
                      {p.comments.map((c) => (
                        <p key={c.id} data-testid="comment">
                          <span className="font-medium">{c.user.name}</span>{" "}
                          <span className="text-muted text-xs">
                            {format.dateTime(c.createdAt, {
                              dateStyle: "medium",
                              timeStyle: "short",
                              timeZone: ctx.timeZone,
                            })}
                          </span>
                          {c.mentioned ? (
                            <span className="text-muted text-xs">
                              {" "}
                              · {t("commentAsked", { name: c.mentioned.name })}
                            </span>
                          ) : null}
                          <br />
                          {c.text}
                        </p>
                      ))}
                      {p.status === "OPEN" || p.status === "SCHEDULED" ? (
                        <ActionForm
                          action={commentAction.bind(null, orgSlug, p.id)}
                          submitLabel={t("commentAdd")}
                          pendingLabel={t("saving")}
                          submitVariant="secondary"
                          className="flex flex-wrap items-end gap-2"
                        >
                          <SelectField
                            name="quick"
                            label={t("quickNote")}
                            placeholder={t("quickNoteNone")}
                            options={quickNotes}
                          />
                          <TextField name="text" label={t("commentLabel")} />
                          {mentionable.get(p.id)?.length ? (
                            <SelectField
                              name="mentionUserId"
                              label={t("commentMention")}
                              placeholder={t("commentMentionNobody")}
                              options={mentionable.get(p.id)!.map((m) => ({
                                value: m.userId,
                                label: m.name,
                              }))}
                            />
                          ) : null}
                        </ActionForm>
                      ) : null}
                      {p.status === "OPEN" &&
                      (mentionable.get(p.id)?.length || p.assignedToUserId) ? (
                        <ActionForm
                          action={assignProposalAction.bind(null, orgSlug, p.id)}
                          submitLabel={t("assignSubmit")}
                          pendingLabel={t("saving")}
                          submitVariant="secondary"
                          className="flex flex-wrap items-end gap-2"
                        >
                          <SelectField
                            name="userId"
                            label={t("assignLabel")}
                            placeholder={t("assignNobody")}
                            options={(mentionable.get(p.id) ?? []).map((m) => ({
                              value: m.userId,
                              label: m.name,
                            }))}
                          />
                        </ActionForm>
                      ) : null}
                    </div>
                  ) : null}
                  {p.status === "REJECTED" &&
                  p.entityId &&
                  !p.pauseLiftedAt &&
                  (p.rejectionReason === "NOT_NEEDED" || p.rejectionReason === "ALREADY_DONE") ? (
                    <div className="flex flex-wrap items-center gap-3" data-testid="lift-pause">
                      <p className="text-muted text-xs">{t("pauseHint")}</p>
                      <ActionForm
                        action={liftPauseAction.bind(null, orgSlug, p.id)}
                        submitLabel={t("liftPause")}
                        pendingLabel={t("saving")}
                        submitVariant="secondary"
                      >
                        <span />
                      </ActionForm>
                    </div>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"agents">>>;
type P = Awaited<ReturnType<typeof listProposals>>["items"][number];

function CreditRequest({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as CreditDetail;
  return (
    <>
      <p>
        <Link
          href={`${base}/purchasing/invoices/${p.entityId}`}
          className="text-primary hover:underline"
        >
          {t("creditInvoice", { number: d.invoiceNumber, reference: d.supplierInvoiceNo })}
        </Link>{" "}
        · {t("creditTotal", { total: d.total, currency: d.currency })}
      </p>
      <ul className="divide-border divide-y">
        {d.lines.map((l) => (
          <li key={`${l.lineNo}-${l.reason}`} className="flex justify-between gap-2 py-1">
            <span>
              {t(`creditReasons.${l.reason}`, {
                line: l.lineNo,
                sku: l.sku ?? "—",
                invoiced: l.invoicedPrice,
                ordered: l.orderedPrice ?? "—",
              })}
            </span>
            <span className="ltr-value tabular-nums">{l.amount}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function RaiseNc({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as NcDetail;
  return (
    <>
      <p>
        {d.reason === "EXPIRED_STOCK"
          ? t("ncExpired", {
              branch: d.branch,
              sku: d.sku ?? "",
              lot: d.lot ?? "",
              date: d.expiredOn ?? "",
              warehouses: d.warehouses ?? "",
              quantity: d.quantity ?? "",
            })
          : t("ncCalibration", {
              branch: d.branch,
              equipment: d.equipment ?? "",
              name: d.equipmentName ?? "",
            })}
      </p>
      <p className="text-muted">{t("ncSeverity", { severity: d.severity })}</p>
      {d.nonConformanceId ? (
        <Link
          href={`${base}/food-safety/non-conformances/${d.nonConformanceId}`}
          className="text-primary hover:underline"
        >
          {t("ncRaised", { number: d.nonConformance ?? "" })}
        </Link>
      ) : null}
    </>
  );
}

function PriceChange({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as PriceDetail;
  return (
    <>
      <p>
        <Link href={`${base}/recipes/${p.entityId}`} className="text-primary hover:underline">
          {d.dish}
        </Link>{" "}
        ·{" "}
        <span className="ltr-value tabular-nums">
          {t("priceFromTo", { from: d.price, to: d.newPrice, currency: d.currency })}
        </span>
      </p>
      <p className="text-muted">
        {t("foodCostFromTo", {
          from: d.foodCostPercent,
          to: d.newFoodCostPercent,
          target: d.targetPercent,
          cost: d.costPerPortion,
        })}
      </p>
      {d.effectiveFrom ? <p>{t("priceFrom", { date: d.effectiveFrom })}</p> : null}
    </>
  );
}

/** Regulars who stopped coming; a segment and a draft campaign on approval (ADR-182). */
function WinBack({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    count: number;
    reachable: number;
    spend: string;
    currency: string;
    lapsedDays: number;
    lostDays: number;
    minOrders: number;
    channel: string;
    message: string;
    campaignId?: string;
  };
  return (
    <>
      <p>
        {t("winBackLine", {
          count: d.count,
          reachable: d.reachable,
          minOrders: d.minOrders,
          lapsedDays: d.lapsedDays,
          lostDays: d.lostDays,
        })}
      </p>
      <p className="text-muted ltr-value tabular-nums">
        {t("winBackSpend", { spend: d.spend, currency: d.currency, channel: d.channel })}
      </p>
      <blockquote className="border-border border-s-2 ps-3 text-sm whitespace-pre-line">
        {d.message}
      </blockquote>
      {d.campaignId ? (
        <Link
          href={`${base}/pos/customers/campaigns/${d.campaignId}`}
          className="text-primary hover:underline"
        >
          {t("winBackDraftMade")}
        </Link>
      ) : (
        <p className="text-muted text-xs">{t("winBackNote")}</p>
      )}
    </>
  );
}

/** A cheaper approved supplier for a product, made preferred on approval (ADR-181). */
function SupplierSwitch({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    sku: string;
    name: string;
    from: string;
    fromName: string;
    to: string;
    toName: string;
    fromPrice: string;
    toPrice: string;
    unit: string;
    saving: string;
    currency: string;
    productId: string;
  };
  return (
    <>
      <p>
        <Link
          href={`${base}/catalog/products/${d.productId}`}
          className="text-primary hover:underline"
        >
          {d.sku} {d.name}
        </Link>
      </p>
      <p className="ltr-value tabular-nums">
        {t("supplierSwitchLine", {
          from: `${d.from} ${d.fromName}`,
          to: `${d.to} ${d.toName}`,
          fromPrice: d.fromPrice,
          toPrice: d.toPrice,
          unit: d.unit,
          currency: d.currency,
          saving: d.saving,
        })}
      </p>
      <p className="text-muted text-xs">{t("supplierSwitchNote")}</p>
    </>
  );
}

/** Hours to staff differently next week, for the manager to take on (ADR-178). */
function RosterReview({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    branch: string;
    week: string;
    weeksLookedAt: number;
    currency: string;
    bands: Array<{
      weekday: number;
      from: number;
      to: number;
      direction: "OVER" | "UNDER";
      avgStaff: string;
      suggestedStaff: string;
      avgSales: string;
    }>;
  };
  return (
    <>
      <p>
        <Link
          href={`${base}/hr/rosters?branch=${p.branchId}&week=${d.week}`}
          className="text-primary hover:underline"
        >
          {t("rosterReviewTitle", { branch: d.branch, week: d.week })}
        </Link>
      </p>
      <ul className="divide-border divide-y">
        {d.bands.map((b, i) => (
          <li key={i} className="py-1">
            {t("rosterBand", {
              day: b.weekday,
              from: String(b.from).padStart(2, "0"),
              to: String(b.to).padStart(2, "0"),
              direction: b.direction,
              staff: b.avgStaff,
              suggested: b.suggestedStaff,
              sales: b.avgSales,
              currency: d.currency,
            })}
          </li>
        ))}
      </ul>
      <p className="text-muted text-xs">{t("rosterReviewNote", { weeks: d.weeksLookedAt })}</p>
    </>
  );
}

/** Stock likely to expire unused, sent where it will be used; a draft shipment on approval (ADR-177). */
function RosterDraft({ p, t }: { p: P; t: T }) {
  const d = p.detail as {
    branch: string;
    week: string;
    currency: string;
    days: Array<{
      day: string;
      forecast: string;
      neededHours: number;
      plannedHours: number;
      gapHours: number;
      shifts: unknown[];
    }>;
  };
  return (
    <>
      <p>
        <span className="ltr-value">{d.branch}</span> · {d.week}
      </p>
      <ul className="text-muted list-disc ps-5">
        {d.days.map((x) => (
          <li key={x.day} className="tabular-nums">
            {t("rosterDraftLine", {
              day: x.day,
              forecast: x.forecast,
              currency: d.currency,
              shifts: x.shifts.length,
              planned: x.plannedHours,
              needed: x.neededHours,
              gap: x.gapHours,
            })}
          </li>
        ))}
      </ul>
    </>
  );
}

function Availability({ p, t }: { p: P; t: T }) {
  const d = p.detail as {
    branch: string;
    item: string;
    available: boolean;
    units: number;
    short: string[];
  };
  return (
    <p>
      {t("availabilityLine", {
        branch: d.branch,
        item: d.item,
        available: d.available ? "yes" : "no",
        units: d.units,
        short: d.short.join(", "),
      })}
    </p>
  );
}

function Produce({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    warehouse: string;
    plannedFor: string;
    lines: Array<{
      recipe: string;
      sku: string;
      batches: string;
      quantity: string;
      unit: string;
      reason: string;
    }>;
    productionOrders?: string[];
  };
  return (
    <>
      <p>
        <span className="ltr-value">{d.warehouse}</span> · {d.plannedFor}
      </p>
      <ul className="text-muted list-disc ps-5">
        {d.lines.map((l) => (
          <li key={l.recipe} className="tabular-nums">
            {t("prepLine", {
              recipe: l.recipe,
              sku: l.sku,
              batches: Number(l.batches),
              quantity: l.quantity,
              unit: l.unit,
              reason: l.reason,
            })}
          </li>
        ))}
      </ul>
      {d.productionOrders?.length ? (
        <Link href={`${base}/production`} className="text-primary hover:underline">
          {t("prepOrdersMade", { numbers: d.productionOrders.join(", ") })}
        </Link>
      ) : null}
    </>
  );
}

function Transfer({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    from: string;
    to: string;
    sku: string;
    name: string;
    lot: string;
    expiresOn: string;
    quantity: string;
    unit: string;
    surplus: string;
    value: string;
    currency: string;
    shipmentId?: string;
    shipment?: string;
  };
  return (
    <>
      <p>
        <span className="ltr-value">
          {d.from} → {d.to}
        </span>{" "}
        · {d.sku} {d.name}
      </p>
      <p className="text-muted ltr-value tabular-nums">
        {t("transferLine", {
          quantity: d.quantity,
          unit: d.unit,
          lot: d.lot,
          date: d.expiresOn,
          surplus: d.surplus,
          value: d.value,
          currency: d.currency,
        })}
      </p>
      {d.shipmentId ? (
        <Link
          href={`${base}/inventory/shipments/${d.shipmentId}`}
          className="text-primary hover:underline"
        >
          {t("transferDraftMade", { number: d.shipment ?? "" })}
        </Link>
      ) : null}
    </>
  );
}

/** A same-food ingredient swap, made as a draft recipe on approval (ADR-165). */
function RecipeChange({ p, base, t }: { p: P; base: string; t: T }) {
  const d = p.detail as {
    dish: string;
    from: { sku: string; name: string };
    to: { sku: string; name: string };
    costPerPortion: string;
    newCostPerPortion: string;
    foodCostPercent: string;
    newFoodCostPercent: string;
    targetPercent: string;
    currency: string;
    draftVersionId?: string;
  };
  return (
    <>
      <p>
        <Link href={`${base}/recipes/${p.entityId}`} className="text-primary hover:underline">
          {d.dish}
        </Link>{" "}
        ·{" "}
        <span className="ltr-value">
          {t("swapFromTo", {
            from: `${d.from.sku} ${d.from.name}`,
            to: `${d.to.sku} ${d.to.name}`,
          })}
        </span>
      </p>
      <p className="text-muted">
        {t("foodCostFromTo", {
          from: d.foodCostPercent,
          to: d.newFoodCostPercent,
          target: d.targetPercent,
          cost: `${d.costPerPortion} → ${d.newCostPerPortion} ${d.currency}`,
        })}
      </p>
      <p className="text-muted">{t("swapSameFood")}</p>
      {d.draftVersionId ? (
        <Link href={`${base}/recipes/${p.entityId}`} className="text-primary hover:underline">
          {t("swapDraftMade")}
        </Link>
      ) : null}
    </>
  );
}

/** A next step from a Claude investigation, taken on by a person (ADR-149). */
function FollowUp({ p, base, t, lang }: { p: P; base: string; t: T; lang: "en" | "ar" }) {
  const d = p.detail as {
    findingCode?: string;
    outside?: boolean;
    source?: string | null;
    nextStep: {
      kind: "MESSAGE" | "CHECK" | "CHANGE";
      title: { en: string; ar: string };
      body: { en: string; ar: string };
    };
  };
  return (
    <>
      <p className="font-medium">
        {t(`nextStepKinds.${d.nextStep.kind}`)}: {d.nextStep.title[lang]}
      </p>
      <p className="whitespace-pre-line">{d.nextStep.body[lang]}</p>
      {d.outside ? (
        <p className="text-muted text-xs">{t("fromOutsideAgent", { source: d.source || "MCP" })}</p>
      ) : null}
      <Link href={`${base}/agents/runs/${p.runId}`} className="text-primary hover:underline">
        {t("fromRun")}
      </Link>
    </>
  );
}
