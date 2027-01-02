# Food Ambassador — Decisions and Assumptions

Status values: **Accepted** (in effect), **Proposed** (default we will use
unless the product owner says otherwise), **Open** (needs an answer before the
milestone listed).

---

## Architecture decision records

### ADR-001 Modular monolith — Accepted (M0)

One Next.js app + one PostgreSQL database, organized by business domain with
enforced module boundaries (ARCHITECTURE.md §2). Rationale: strong
transactional consistency across inventory, procurement and finance is far
easier in one database; team size and load do not justify distributed systems.
Revisit if a module needs independent scaling or deployment.

### ADR-002 Stack and versions — Accepted (M0)

Node 22, pnpm 10, Next.js 16.4 (App Router, TypeScript strict), React 19.3,
Tailwind CSS 4, PostgreSQL 16, Prisma ORM **7.10** with `@prisma/adapter-pg`,
Zod 4, decimal.js, Vitest 5, Playwright 1.63. Exact versions are pinned in
`package.json` and the lockfile.

- Prisma 8 exists only as release candidates at the time of writing, so the
  latest stable major (7) was chosen. Upgrade when 8 is GA.
- Playwright is pinned to the version of the browsers available in the
  development/CI image.

### ADR-003 Decimal-only numerics — Accepted (M0)

`NUMERIC` columns and `decimal.js` for quantities, costs and money; JS numbers
are rejected for non-integers (`toDecimal`). Scales in DATA_MODEL.md §1.4.
Rounding: half-up, once, at persistence boundaries.

### ADR-004 Next.js Cache Components disabled — Accepted (M0)

The scaffold enabled `cacheComponents` and `partialPrefetching`. Both were
turned off: almost every page is per-tenant/per-user, and a mis-keyed shared
cache entry would be a cross-tenant leak. Dynamic rendering per request is the
safe default. Re-enable only with a documented caching policy and tests.

### ADR-005 Inventory as an append-only ledger with a locked projection — Accepted (M0 design, implemented M2)

Stock is never edited; it is the sum of immutable ledger entries. A
`stock_balances` projection is updated in the same transaction under row locks,
with CHECK constraints preventing negative stock and a deterministic
`posting_key` unique constraint preventing double posting. Corrections are
reversals/adjustments. Full rules in DATA_MODEL.md §4.

### ADR-006 Tenant isolation layers — Accepted (implemented M1)

1. **Application layer**: a `TenantContext` (resolved server-side from the
   session + an `ACTIVE` membership in the org named by the URL slug) is
   required by every service; every query filters by `organizationId`; lookups
   by ID that miss — including other tenants' IDs — return `NOT_FOUND`.
2. **Composite foreign keys** `(organization_id, x_id)` make cross-tenant
   references impossible even for code that bypasses RLS.
3. **PostgreSQL row-level security**: `withTenantTx` sets
   `app.organization_id` and `SET LOCAL ROLE fa_tenant` for the transaction;
   policies on all tenant tables restrict reads and writes to that org, and
   `fa_tenant` has no access to credentials/sessions. The M1 spike worked
   cleanly (one extra round-trip per transaction), so it was adopted.
   System operations (sign-up, invitation acceptance, membership lookup) use
   `withSystemTx` explicitly and filter by the authenticated user.

### ADR-007 Authentication library — Accepted (M1)

**Better Auth 1.7** for email/password sign-in, scrypt password hashing,
database sessions (7-day expiry, refreshed daily) in httpOnly cookies, and
rate limiting. Only its authentication features are used; organizations,
memberships and RBAC are our own tables. Sign-in/sign-up run as server actions
that call `auth.api` directly and apply the same rate limits as the HTTP
endpoints.

### ADR-008 Background jobs — Proposed (decide when first needed)

PostgreSQL-backed job table + worker process from the same codebase before
introducing Redis/queues.

### ADR-009 Identifiers — Accepted (M0 design)

UUIDv7 primary keys; per-org human-readable document numbers.

### ADR-010 Tenant addressing in URLs — Accepted (M1)

Path-based: `/o/{orgSlug}/...`. The slug only selects the organization; access
is granted by membership lookup on the server.

### ADR-011 Locale handling — Accepted (M1)

`next-intl` without locale routing. Locale = `fa_locale` cookie (set at
sign-in from the user profile and by the language switcher, which also saves
it to the profile), else the browser's Accept-Language, else English.
`<html lang dir>` follows the locale; layouts use logical CSS properties;
Latin values (codes, emails) are wrapped in `.ltr-value` inside Arabic text.

### ADR-012 Invitations by link, no email yet — Accepted (M1)

No email provider is configured, so an invitation produces a single-use link
(256-bit token, stored only as a SHA-256 hash, 7-day expiry) shown once to the
inviter to share. The accepting account's email must match the invitation.
Email delivery is Q-10.

### ADR-013 Database roles — Accepted (M1)

The app connects with one role that owns the schema and runs migrations
(`DATABASE_URL`). The first migration creates the NOLOGIN role `fa_tenant`
and grants it to the migrating role, which is what allows `SET LOCAL ROLE`.
Therefore **the role that runs migrations must be the role the app connects
with** (or be granted `fa_tenant` manually). The migrating role needs
`CREATEROLE` the first time (managed PostgreSQL services allow this).

### ADR-014 Client IP for rate limiting — Accepted (M1)

`X-Forwarded-For` is client-controlled except for entries appended by your
own proxies. `proxy.ts` takes the entry `TRUSTED_PROXY_HOPS` from the end,
overwrites the internal `x-client-ip` header with it, and both the auth
actions and Better Auth read only that header. Set `TRUSTED_PROXY_HOPS=0`
when the app is exposed directly (all clients then share one bucket — safe
but strict).

### ADR-015 Next.js server actions for UI mutations — Accepted (M1)

Forms post to server actions (CSRF-protected by Next's Origin check). Every
action re-resolves the TenantContext from the session and the URL slug —
never from hidden form fields — then calls the same service functions the
future `/api/v1` handlers will use. Creation forms send an idempotency key
generated per logical submission (reused on retry, discarded on success).

### ADR-016 Immediate transfers, no in-transit stage — Accepted (M2; extended by ADR-026)

Transfers post TRANSFER_OUT and TRANSFER_IN in one transaction. This fits
transfers within a site and short same-day moves. Inter-branch transfers with
a dispatch/receive gap (stock "on the truck") need a transit stage — a
per-organization transit warehouse (A-08) with DISPATCHED → RECEIVED
documents — planned with M3 receiving. Until then, stock is never "lost"
between sites, but a transfer is assumed to arrive when posted.

### ADR-017 Stock count method — Accepted (M2)

Counts cover AVAILABLE stock. The system quantity is captured per line at the
moment it is counted and the adjustment is counted − that quantity, so
movements during a multi-hour count neither get lost nor double-counted, and
the warehouse need not be frozen. The UI shows the system quantity only after
a line is counted (blind count). Posting requires `inventory.count.approve`;
separation of counter and approver is supported by permissions but not
enforced as a rule.

### ADR-018 Permissions added by data migrations — Accepted (M2)

New permissions reach existing organizations through SQL data migrations,
while new organizations get them from `SYSTEM_ROLE_TEMPLATES`. A unit test
(`permission-migrations.test.ts`) fails if the two disagree. Customized
system roles keep their customizations; migrations only add.

### ADR-019 Monotonic UUIDv7 — Accepted (M2)

`uuidv7()` uses RFC 9562's 12-bit counter so IDs created in one process are
strictly increasing even within a millisecond. Document lines are ordered by
ID; random sub-millisecond ordering previously made a transfer's OUT/IN lines
appear in random order (caught by an intermittent test failure).

### ADR-020 Translation keys in validation — Accepted (M2)

All validation and business-rule errors (including decimal parsing and CSV
row errors) carry translation keys, never English sentences, so every message
is localized. Messages may use values from the error details (e.g.
`{available}` for INSUFFICIENT_STOCK).

### ADR-021 Moving weighted average valuation — Accepted (M3, decides Q-01)

Stock is valued at a moving weighted average cost per product × warehouse,
in the organization's base currency. Every ledger entry stores its unit cost
and signed value change, so any stock value can be traced to the movements
that produced it.

- **Inbound** movements add value at their own unit cost (receipt price,
  opening balance cost). A movement with no cost of its own (count gain,
  adjustment without a cost) uses the current average. If no average has
  ever been known it adds quantity at zero value, and the product is flagged
  _cost missing_ until it is revalued. Costs are never guessed.
- **Outbound** movements (consumption, write-off, transfer out, negative
  adjustments) leave at the current average. Reversals of inbound movements
  remove the value they added (ADR-024).
  The last unit out takes the exact remaining value, so value never goes
  negative and is zero whenever quantity is zero.
- **Reversals of outbound movements** put stock back at the cost it left with.
- **Transfers** carry the source average to the destination warehouse.
  Location and status changes inside one warehouse do not change value.
- **Revaluation** sets a new average for the stock on hand through its own
  document (permission `inventory.valuation.revalue`), so value changes are
  never direct edits.
- The average is kept after stock reaches zero and is used for the next
  movement that has no cost of its own.
- Each lot's receipt cost stays on its ledger entries for reference;
  FIFO / specific-lot costing is not offered.

### ADR-022 Full point of sale in scope — Accepted (decides Q-14)

Food Ambassador will include its own point of sale and customer channels
(cashier, tables, waiter app, kitchen display, payments, tax e-invoicing,
online ordering, loyalty, promotions, gift cards), not only a back office
fed by another POS. The work is planned as milestones POS1–POS5 after M4
(PROJECT_PLAN.md) because sales consume stock through recipes.

Constraints that follow from this decision:

- Selling in Saudi Arabia requires ZATCA Phase 2 e-invoicing, and Egypt
  has its own e-receipt system. The POS must not be used for live sales in a
  market until that market's e-invoicing work (POS4) is done and tested.
- Card payments run through a certified payment provider and terminals
  (Q-15). Food Ambassador never stores card numbers, so its own PCI scope
  stays minimal.
- The cashier must keep taking orders through short network outages
  (offline queue with idempotent sync), which is why it is a separate
  client on the same order engine.
- POS connectors for other systems (e.g. Foodics) remain possible later
  (M10) but are no longer the main way sales arrive.

### ADR-023 Purchasing and receiving rules — Accepted (M3b; defaults for Q-04, Q-05, Q-09)

- **Approval (Q-04 default):** one optional approval limit per organization.
  No limit (the default) means submitting approves the order. With a limit,
  orders above it wait for approval by someone with `purchasing.approve` who
  neither created nor submitted the order. Multi-level approval:
  superseded by ADR-049 (Q-04 decided).
- **Over-receipt (Q-09 default):** 0 %. Each organization can set a
  tolerance; accepted quantity per line may never exceed ordered ×
  (1 + tolerance).
- **Currency (Q-05 default):** orders are in the base currency only.
- **Rejected goods never enter stock.** A receipt line records received =
  accepted + rejected, with a reason for any rejection. Only accepted
  quantity is posted (AVAILABLE, or QUARANTINE when flagged for
  inspection). Goods rejected later go through quarantine → reject as before.
- **Receipts post when created** (no draft) at the price charged, which may
  differ from the order price; the difference is kept for supplier
  performance. Expired or recall-held lots cannot be accepted.
- **Temperature is required** when accepting chilled or frozen products
  (standard receiving check); the value is recorded, but no limits are
  enforced because acceptable ranges depend on the product and market (Q-02).
- **Receipt reversal** happens only from purchasing (`purchasing.manage`):
  it reverses the stock document and reduces the order's received
  quantities in one transaction. It is refused once the stock has been
  used, or when the order is closed or cancelled.
- **Concurrency:** every order change and every receipt locks the order
  row, so parallel receipts cannot over-receive.
- **Supplier performance** is computed only from posted receipts; a rate is
  shown as "not enough data" rather than 0 % or 100 % when nothing can be
  measured.
- Lots stay unique per (organization, product, lot code); the supplier is
  known from the receipt line. Adding the supplier to the lot key is
  deferred until a customer receives the same lot code from two suppliers.

### ADR-024 Reversing an inbound entry removes the value it added — Accepted (M3b, amends ADR-021)

ADR-021 took reversed inbound stock out at the current average. That leaves
the value of a wrong-price receipt behind: reversing 10 units received at
100 into stock of 10 units at 10 removed 550 instead of 1,000. From M3b a
reversal of an inbound entry removes exactly the value that entry added,
capped at the value on hand; if the cap is reached while units remain, they
are left at zero value and flagged cost missing. Outbound reversals and
paired documents (transfers, status changes) are unchanged. History
replayed by the M3a migration keeps the earlier rule (it only affected
development and test data).

### ADR-025 Categories and reorder levels — Accepted (M3c; default for Q-13)

- **Categories (Q-13 default):** one flat list per organization, optional
  on each product. Archived categories cannot be newly assigned; products
  keep theirs. A hierarchy can be added later without changing products.
- **Reorder levels** are set per product × warehouse as minimum and maximum
  in the product's base unit (entered in any convertible unit).
- **Suggestion:** when usable stock (AVAILABLE, not expired, not on recall
  hold, minus reservations) plus stock still to arrive on open orders
  (draft, awaiting approval, approved, partly received) is at or below the
  minimum, order up to the maximum, rounded up to whole purchase units and
  at least the supplier's minimum order.
- **Supplier:** the preferred supplier of the product, or the only one;
  otherwise the buyer chooses. Draft orders are created one per supplier at
  the supplier's last known price. Lines without a supplier or a known price
  are skipped and listed, never priced by guess. Suggestions are always
  recomputed on the server when orders are created.

### ADR-026 Shipments with an in-transit stage — Accepted (M3c, extends ADR-016)

Immediate transfers stay for moves within a site. Moves with a gap between
leaving and arriving use **shipments** (`SHP-` numbers):

- **Draft** at the source: lines pick a specific stock line (product, lot,
  location) and a quantity in any convertible unit. Only users with
  `inventory.transfer` at the source can edit, dispatch or cancel; the
  destination can be any active warehouse of the organization.
- **Dispatch** (`DSP-` document) moves the quantity from AVAILABLE to a new
  `IN_TRANSIT` status **at the source warehouse**. Value stays with the
  source (no new transit warehouse — this replaces assumption A-08), so the
  stock-value report always shows stock on the truck where it left from.
  Expired or recall-held lots cannot be dispatched.
- **Receive** (`TRR-` document) needs `inventory.transfer` at the
  destination. Every line is answered with the received quantity: received
  stock goes from IN_TRANSIT at the source to AVAILABLE at the destination
  carrying its value; any shortage is written off from IN_TRANSIT with a
  required reason (damaged, lost, short-shipped, other). Receiving more than
  was dispatched is refused.
- **Cancel**: a draft is just cancelled; a shipment in transit is recalled
  with a document that returns the stock to AVAILABLE at the source.
- Shipment documents cannot be reversed from the documents screen; the
  shipment's own actions are the only way to change them. IN_TRANSIT stock
  cannot be adjusted, written off, transferred or status-changed by hand.
- Shipments are visible to users who see stock at either end.

### ADR-027 Organization-wide read of master data — Accepted (M3c)

`catalog.view` and `suppliers.view` granted by a branch- or warehouse-scoped
role apply to the whole organization. Products, units and suppliers are
shared master data, not stock; without this, a branch storekeeper could not
post anything, because postings must read the product. Stock, costs and
documents stay scoped. Found by a scoped-user integration test.

### ADR-028 Landed cost — Accepted (M3c, extends ADR-021)

- A **landed cost** is a charge (freight, customs duty, insurance, handling,
  other) in the base currency added to one posted goods receipt that put
  stock in. Each charge is its own `LCA-` document; several can be added.
- **Allocation** over the receipt's accepted lines: by **line value** at the
  charged price (default), or by **quantity** when all those lines share one
  base unit. Shares are rounded to money scale and always add up to the
  amount exactly (largest remainder).
- **Valuation (moving average, ADR-021):** the share of a line is added to
  the product × warehouse value only for units still on hand —
  min(on hand, received) ÷ received of it. The rest relates to stock already
  used and is recorded as **expensed** (for finance in M7), never spread over
  other stock. Quantity never changes; the average is recomputed (kept as
  is while costs are missing). This is an approximation: average costing
  does not track which units are from which receipt.
- Needs `inventory.valuation.revalue` at the receipt's warehouse.
  Append-only; a landed cost cannot be reversed (correct it with a
  revaluation), and a receipt with landed costs can no longer be reversed.
- Not yet: charges in a foreign currency (Q-05), allocation by weight or
  volume (needs product weights), one charge over several receipts, and
  linking the charge to a carrier's invoice (M7).

### ADR-029 Purchase requisitions — Accepted (M3c)

- A **requisition** (`REQ-` number) asks for goods for one warehouse, with
  lines (product, quantity in any convertible unit, note), an optional
  needed-by date and a note. One line per product.
- New permission **`purchasing.request`** (scopable), granted by data
  migration to Administrator, Operations Manager, Procurement, Warehouse and
  Branch Manager. Requesters edit drafts, submit, and cancel while nothing
  is ordered. Requisitions are visible with `purchasing.view` or
  `purchasing.request` at the warehouse.
- Statuses: DRAFT → SUBMITTED → PARTIALLY_ORDERED → ORDERED; a buyer can
  REJECT a submitted one (nothing ordered) or CLOSE a partly ordered one,
  always with a reason; a requester can CANCEL.
- **Ordering:** a buyer (`purchasing.manage` at the warehouse) picks a
  supplier and the open lines; one draft purchase order is created for the
  requisition's warehouse in the requested quantities and units, at prices
  the buyer enters. The supplier's last price is offered only when quoted in
  the same unit — never converted or guessed. The order goes through the
  normal approval (ADR-023). Requisitions themselves need no approval
  (Q-04 still open).
- Each line links to its order line. Removing that order line from a draft,
  or cancelling the order, frees the line to be ordered again; a short-closed
  or received order keeps it.
- Requisitions do not count as "on order" for reorder suggestions (ADR-025).

### ADR-030 Recipes and versions — Accepted (M4a)

- A **recipe** has a code, English/Arabic name and a type: **DISH** (served,
  costed per portion; portions required) or **PREPARATION** (sauce, dough,
  stock; usable as a sub-recipe, costed per yield unit).
- Content lives in numbered **versions**: DRAFT → ACTIVE → RETIRED. At most
  one active and one draft per recipe (partial unique indexes). Only drafts
  change — enforced in the service and by database triggers. Activating
  retires the previous version and stores a cost snapshot. A new draft
  copies the active (or latest) version; a draft other than version 1 can be
  discarded.
- A version's **yield** is a quantity in a unit of fixed size (kg, l, each…);
  cooking loss is part of the yield. Each **ingredient** is a product or a
  preparation, with a net quantity in any unit that converts (product
  conversions for products; fixed-size units of the same dimension for
  sub-recipes) and a **waste fraction** (trim loss): gross = net ÷ (1 − w).
- **Sub-recipes** resolve to their active version at costing time. A recipe
  can never contain itself directly or through others: checked when adding a
  sub-recipe and again on activation, under an organization-wide lock.
  Recipes used by active or draft versions cannot be archived.
- Permissions: `recipes.view` (organization-wide even from scoped roles,
  like ADR-027), `recipes.manage`, `recipes.costs.view`.

### ADR-031 Recipe cost sources and snapshots — Accepted (M4a, extends ADR-021)

- Three sources per product, per base unit:
  1. **AVERAGE** — stock value ÷ quantity over stock on hand that has a
     known cost (ADR-021), in one warehouse or the whole organization;
  2. **LAST_PURCHASE** — price on the latest posted goods receipt (landed
     cost not included);
  3. **STANDARD** — a manual cost with an effective date (append-only
     history; the latest effective on the calculation date applies).
- The user picks a source; it is tried first, then the others in the order
  above. Each line records the source actually used. A line with no cost in
  any source is reported as missing and left out of the totals — never
  estimated. Unit mismatches and missing sub-recipe versions are reported the
  same way.
- Line cost = gross quantity in the base (or yield) unit × unit cost, at
  money scale; a version's cost per yield unit (6 dp) feeds its parents.
- **Snapshots** store the totals in NUMERIC columns and the complete
  line-by-line breakdown (decimal strings, sources and references), the
  policy, warehouse and date, so a past cost is reproducible after prices
  change. One is stored on activation (stock average, organization-wide);
  more can be saved by hand. Snapshots are append-only.

### ADR-032 Selling prices, food cost targets and menu tools — Accepted (M4b)

- **Selling price** per dish in the base currency, **excluding VAT** until
  tax handling (M7), with an effective date; append-only history; the price
  in effect today (organization time zone) is used. One price per dish for
  now; branch and channel prices come with the POS (POS1).
- **Target food cost** (cost ÷ price) for the organization, optionally
  overridden per dish (0 < target < 100 %). There is no default target: until
  one is set, dishes show "no target" instead of an invented threshold.
- **Status per dish:** INCOMPLETE when any ingredient has no cost (never
  compared with the target — it would look better than it is), else
  NO_PRICE, else NO_TARGET, else ABOVE_TARGET when cost ÷ price > target,
  else OK (exactly at target is within it). Price for target = cost ÷
  target, rounded up to 0.01.
- **Price simulator:** a what-if unit cost for one product is applied to
  every active dish that uses it, also through sub-recipes; the result is
  shown before/after and nothing is stored or posted.
- **Bulk replacement:** replaces a product with another in the active
  version of selected recipes by creating a new version each (quantity ×
  factor, same unit); recipes with an open draft, not using the product, or
  whose unit does not convert for the new product are skipped and reported.
  The new versions stay drafts or are activated at once (with snapshots).
- **Method** text belongs to the version and is locked with it; the recipe
  card shows costs only to users with `recipes.costs.view` who ask for them.

### ADR-033 Lot traceability from recorded facts — Accepted (M6a)

- A trace is built only from what was recorded: ledger entries of the lot,
  goods receipt lines (supplier, order, delivery note, temperature) and
  shipments. Nothing is inferred to fill holes.
- **Backward:** the receipts that brought the lot in, with supplier contact.
  **Forward:** current stock by warehouse, location and status, shipments,
  and every movement in time order. Totals: brought in, left the business
  (write-offs, consumption, returns), on hand.
- **Gaps are reported explicitly:** stock that entered without a supplier
  (opening balance, positive adjustment or count) and outbound use of the
  same product without a lot in a warehouse where the lot was present.
  Until sales and production consume stock (M7), the trace states that
  consumption is not recorded.
- `traceability.view` is organization-wide (a lot crosses branches); scoped
  roles do not get it.

### ADR-034 Recalls — Accepted (M6a)

- A recall (`RCL-` number) has a title, reason and scope of lots — chosen
  by search or "all lots received from a supplier (and product)".
- **DRAFT is a simulation:** the page shows the affected stock by place and
  status, quantities in transit, suppliers and receipts; nothing changes.
- **Activation** (`recalls.manage`, all warehouses regardless of the user's
  scope): the lots get **recall hold**, the stock at that moment is stored,
  and AVAILABLE and QUARANTINE stock moves to **ON_HOLD** through status
  change documents (one per warehouse, linked to the recall). Recall-held
  lots cannot be transferred, dispatched or released; shipments in transit
  arrive ON_HOLD.
- **Closing:** DISPOSED writes off the ON_HOLD stock of the lots (reason
  RECALLED, documents linked) and keeps the hold; RELEASED lifts the recall
  hold (unless another live recall holds the lot) and leaves the stock
  ON_HOLD for a person with release permission to free after checking — a
  recall never releases stock to use automatically. A draft can be
  cancelled. Every step is audited; the report is printable.
- The application role may update only `inventory_lots.recall_hold`; lots
  stay otherwise immutable.

### ADR-035 Food safety records, checklists and corrective actions — Accepted (M6b)

- **Monitoring points** per branch (fridge, freezer, hot holding, cooking,
  ambient, other) with at least one temperature limit (°C, inclusive). The
  limits are set by the organization — no regulatory values are assumed
  (they depend on the market, Q-02).
- **Records:** temperature readings against a point (judged on the server
  against the limits at that moment, which are copied onto the record), and
  pass/fail hygiene, cleaning, pest-control and other checks. Records are
  evidence: never edited or deleted. Out of spec or failed requires the
  immediate action taken and opens a non-conformance (MEDIUM) in the same
  transaction.
- **Checklists:** organization-wide templates with yes/no and number items
  (optional range); items are retired, not deleted. A run is completed in
  one submission for a branch, every item answered; answers keep the item
  text and range as they were. Failures open one non-conformance per run
  (HIGH when more than one item failed).
- **Non-conformances** (`NC-`): branch, title, description, severity
  (LOW…CRITICAL), source (manual, record, checklist), status OPEN →
  INVESTIGATING (root cause) → ACTION_PLANNED (first action) → CLOSED.
  **Corrective actions** have an optional owner (an active member) and due
  date, are done with a note and **verified by someone else** (also a DB
  check). Closing requires every action verified; open actions past their
  due date are overdue.
- Permissions `foodsafety.view`, `foodsafety.record`, `foodsafety.manage`,
  all branch-scopable; templates are shared and managed by anyone with
  `foodsafety.manage` somewhere.

### ADR-036 Sales import and recipe-based consumption — Accepted (M7a)

- Sales arrive as **CSV files** per warehouse (no live POS connection is
  claimed): date, external id (unique per sold line), item code, optional
  item type, quantity, optional net amount (as given, excluding VAT — no tax
  is calculated until Q-02) and channel.
- **Item:** a recipe code — a DISH is sold in portions, a PREPARATION in its
  yield unit — or a product SKU (sold in its base unit). A code that is both
  needs `item_type`. Recipes need an active version; the version used is
  stored on the line.
- **Idempotent:** an external id is posted at most once (partial unique
  index over active lines; imports are serialized per organization). Lines
  already imported are skipped and counted, so a file can be uploaded again.
- **All or nothing:** every row is validated, recipes are exploded (gross
  quantities with waste, sub-recipes through their active versions), and the
  stock plan is checked before anything is written. Any problem — unknown
  item, no active version, unit that does not convert, not enough usable
  stock — rejects the file with every problem listed. Stock never goes
  negative.
- **Posting:** one CONSUMPTION document per import; per product, AVAILABLE
  stock is taken first-expired-first-out, expired and recall-held lots
  excluded. Its value at moving average is the import's cost of sales.
  Consumption shows in lot traceability.
- **Reversal** happens from the sales import (generic reversal is refused):
  stock is restored and the lines become inactive, so the same external ids
  can be imported again from a corrected file.
- Permissions `sales.view`, `sales.import` (warehouse-scopable). Refunds and
  negative quantities are not supported yet.

### ADR-037 VAT setup for Saudi Arabia, Egypt and the GCC — Accepted (answers Q-02 for these markets)

- **One VAT country per organization:** SA, AE, BH, OM, QA, KW or EG. A
  country preset creates the organization's own codes — STD (standard rate
  with its history), ZERO, EXEMPT, OOS — which it can extend; re-applying
  adds missing rates only. Which items are zero-rated or exempt is the
  organization's decision; nothing is assigned automatically.
- **Preset rates** (checked 2026-11-02):

  | Country       | Standard rate history                     | VAT number format check                       |
  | ------------- | ----------------------------------------- | --------------------------------------------- |
  | Saudi Arabia  | 5 % from 2018-01-01; 15 % from 2020-07-01 | 15 digits, first and last 3 (ZATCA BR-KSA-40) |
  | UAE           | 5 % from 2018-01-01                       | 15 digits (TRN)                               |
  | Bahrain       | 5 % from 2019-01-01; 10 % from 2022-01-01 | 15 digits                                     |
  | Oman          | 5 % from 2021-04-16                       | not confirmed — letters/digits only           |
  | Egypt         | 14 % from FY 2017/18                      | 9 digits (secondary sources)                  |
  | Qatar, Kuwait | no VAT in force — no codes created        | —                                             |

  Sources: KPMG GCC VAT comparison; Baker McKenzie GCC VAT framework update
  (2026); KSA Ministerial Decision (Official Gazette 2020-05-15); Oman Royal
  Decree 121/2020; Egypt VAT Law 67/2016 and later amendments; ZATCA
  e-invoicing rule BR-KSA-40. Format checks never prove registration — only
  the tax authority's lookup does.

- **Rates are dated and append-only:** a change in the law is a new rate
  with its effective date; every sale uses the rate on its own date, and
  stores code, rate, net, VAT and gross.
- **Rounding:** VAT per line, half-up to the currency's minor unit (2
  decimals for SAR, AED, EGP, QAR; 3 for BHD, KWD, OMR — from ICU data).
  From net: VAT = net × rate. From gross: VAT = gross × rate ÷ (1 + rate),
  net = gross − VAT, so the parts always add up.
- **Registration:** VAT is charged only when the organization is VAT
  registered, has a default sales code and a valid-format number;
  registering is refused in countries without VAT.
- **Sales import** (amends ADR-036): `net_amount` or `gross_amount` (not
  both) and an optional `tax_code`; the code is the file's, else the dish's,
  else the default; no rate on the sale date is an error.
- **Selling prices** (amends ADR-032): with "prices include VAT" on, a price
  is stored as including VAT; food cost % and margin always use the net
  price at today's rate of the dish's code.
- **VAT summary:** output VAT from imported sales by code and rate for a
  period — not a VAT return. Input VAT from supplier invoices: ADR-038;
  ZATCA Fatoora and Egypt ETA e-invoicing/e-receipts remain POS4.
- Changing the setup needs `org.settings.manage`.

### ADR-038 Supplier invoices with a 3-way match — Accepted (M7b)

- **Invoice** (`PI-` number): supplier, the supplier's own invoice number
  (unique per supplier among invoices that are not cancelled), invoice
  date, due date (defaults to invoice date + the supplier's payment terms)
  and the **total as printed**. DRAFT → POSTED, or CANCELLED with a reason.
  Base currency only (Q-05 default).
- **Goods lines** come only from **posted receipt lines of the same
  supplier** — quantity in the receipt's unit, invoice unit price. The
  order price and the price charged on receiving are copied onto the line.
  **Charge lines** (delivery, packaging …) have a description and a net
  amount.
- **Match per goods line:**
  - quantity: what is still open on the receipt line = accepted quantity −
    everything on other invoices that are not cancelled (drafts included,
    so two drafts cannot both claim the same delivery). More than open =
    QUANTITY_VARIANCE.
  - price: |invoice price − order price| ≤ order price × tolerance =
    matched, else PRICE_VARIANCE. The tolerance is set in purchasing
    settings (default 0 %). The price difference (invoice − order) ×
    quantity is shown for every line.
  - **Total:** the printed total must equal the sum of the line totals,
    rounded to the currency's minor unit.
  - Any variance or a total that does not match makes the invoice an
    **EXCEPTION**; everything is recomputed whenever lines or the header
    change.
- **Exceptions** are approved with a note by **someone other than who
  entered the invoice** (`invoices.manage`); any later change to lines or
  total clears the approval. Posting needs at least one line and, for an
  exception, an approval.
- **VAT per line:** the product's purchase VAT code, an override, or the
  organization's default purchase code, at the rate in force on the
  **invoice date**; computed from net and rounded per line like sales
  (ADR-037). The invoice date cannot change while there are lines, so rates
  stay consistent. Lines store code, rate, net, VAT and gross.
- **Input VAT** in the VAT summary: posted invoices by invoice date, per
  code and rate; reclaimable only when the organization is VAT registered
  (otherwise shown as part of the cost). With both sides the page shows
  output − input as an estimate — not a VAT return.
- **Stock is not touched:** invoices do not change stock or its value.
  Price differences are reported only; charging them to stock (like landed
  cost, ADR-028) is a later decision.
- Invoicing is serialized per supplier (advisory lock) so concurrent
  entries cannot over-invoice a receipt line. `invoices.view` /
  `invoices.manage` are organization-wide permissions (admin, operations
  manager and finance manage; procurement and analyst view).

### ADR-039 Supplier payables: payments, credit notes, balances, export — Accepted (M7c)

- **Settlements** are payments (`PAY-`, method: bank transfer, cash,
  cheque, card, other; reference) and supplier credit notes (`SCN-`, the
  supplier's credit note number — unique per supplier unless voided — net
  amount, VAT code and a reason). A credit note's VAT is computed like an
  invoice line at the rate on its date. Amounts may not have more decimals
  than the currency. Recording needs `payments.manage` (admin, finance) —
  separate from entering invoices, so the person who enters an invoice need
  not be able to pay it.
- **Allocation:** a settlement is applied to posted invoices of the same
  supplier, by amounts per invoice or **earliest due first** (then invoice
  number). An invoice cannot receive more than is open; a settlement cannot
  apply more than it has. What is not applied stays **on account** and can
  be applied later. Allocations are insert-only.
- **Fixed once recorded:** a settlement is never edited; it can only be
  **voided** with a reason (database trigger), which reopens the invoices
  it paid. A posted invoice with payments or credits applied cannot be
  cancelled until they are voided.
- **Balance** per supplier on a date = posted invoices dated up to then −
  payments and credit notes dated up to then. **Aging** buckets the open
  amount of each invoice by days past its due date (invoice date if none):
  not yet due, 1–30, 31–60, 61–90, over 90. Voiding counts from the moment
  it happens: a voided document is excluded from every date.
- **Statement** per supplier and period: opening balance, invoices,
  payments and credit notes with running balance, open invoices, and
  settlements not yet applied.
- **Input VAT** (amends ADR-038): credit notes reduce input VAT in the
  period of their date, per code and rate.
- **Accounting export** (CSV, per period, `invoices.view`):
  - documents — one row per invoice and VAT rate, credit note and payment,
    with supplier VAT number and reference; amounts at the currency's
    decimals.
  - journal — balanced debit/credit lines using the organization's **own
    account codes** (payables, purchases, input VAT, bank/cash), entered in
    purchasing settings; nothing is assumed, and the export is refused until
    they are set. Invoice: Dr purchases (net), Dr input VAT, Cr payables;
    without VAT registration the VAT is part of purchases. Credit note: the
    reverse. Payment: Dr payables, Cr bank.
  - Files are generic; no ERP or bank integration is claimed (Q-06 open).
    A re-export reflects voids since the last one.

### ADR-040 Nutrition, allergens and labels — Accepted (M5a)

- **Nothing is inferred** (A-09). A nutrient left empty is unknown; an
  allergen with no statement is UNKNOWN, never "free from".
- **Allergens tracked:** the 14 of EU Regulation 1169/2011 Annex II for
  every product; the 8 categories of Codex CXS 1-1985 §4.2.1.4 (the basis of
  most Gulf and Egyptian rules) are marked. Which list a market's label must
  use stays open (Q-02); tracking all 14 never hides one.
- **Statements** per product and allergen: CONTAINS, MAY_CONTAIN
  (cross-contact), FREE_FROM, or back to UNKNOWN, with source (supplier
  specification, lab, food database, manual), reference and note.
  Append-only: a new statement supersedes the current one (history kept,
  database trigger). **FREE_FROM needs a reference, can never come from a
  food database, and counts only after a second person verifies it**
  (`nutrition.manage`, not the author). CONTAINS and MAY_CONTAIN count at
  once, verified or not.
- **Nutrition profiles** per product, per 100 g or 100 ml: energy kcal/kJ,
  fat, saturates, carbohydrate, sugars, fibre, protein, salt, sodium (g),
  each nullable. Plausibility checks (saturates ≤ fat, sugars ≤
  carbohydrate, ≤ 100 g per 100 g). Supplier specifications and lab
  results need a reference. Append-only and verified by a second person,
  like statements. No value is derived from another (e.g. salt from
  sodium).
- **Recipe roll-up** over the active version and its active sub-recipes,
  with **net quantities as eaten** (trim waste excluded). A product counts
  in its profile's basis through its base unit or a product conversion
  (e.g. 1 each = 50 g); otherwise it is missing. Per nutrient: unknown
  unless every ingredient has it. Per portion; per 100 g/ml of the finished
  recipe only when its yield is a weight or volume (cooking losses are not
  modelled). A recipe part that cannot be expanded makes every value
  unknown and removes every "free from". Allergens: any CONTAINS →
  contains; else any MAY_CONTAIN → may contain; else FREE_FROM only if
  every ingredient has a verified FREE_FROM; else unknown.
- **Labels** are snapshots of the calculation (values rounded after the EU
  2012 tolerance guidance, exact values kept; ingredient list by edible
  weight; contains / may contain). Generation is refused until: the recipe
  expands fully, energy, fat, saturates, carbohydrate, sugars, protein and
  salt are known, no allergen is unknown, every profile is verified, there
  are portions or a weight/volume yield, and every ingredient has a weight.
  A label waits for review by someone with `labels.approve` other than its
  author; approval is refused if the data changed since (hash of versions,
  profiles and statements). One pending and one approved label per recipe;
  approving replaces the previous one. Only approved, unchanged labels print.
  The layout is generic; market label rules remain Q-02.
- **Allergen matrix:** every active recipe against the 14 allergens.
- Permissions: `nutrition.view`, `nutrition.manage`, `labels.approve`
  (quality and operations managers approve).

### ADR-041 Ingredient library from USDA FoodData Central, Open Food Facts and Wikidata — Accepted (M5b)

- **All three sources**, each for what it is good at: USDA FoodData Central
  for generic ingredients' nutrition (Foundation, SR Legacy, Survey,
  Branded); Open Food Facts for packaged products by barcode, with their
  listed allergens and traces; Wikidata for English and Arabic names.
- **Copies with provenance:** a library record keeps its source id, data
  type, source link, licence and attribution, and notes on how values were
  read. Per organization (tenant data like everything else), unique per
  source and id; a later file updates the copy. A file (by content hash) is
  imported once. Up to 2,000 records per import (one transaction); full
  downloads go through `pnpm library:import`, split into atomic,
  idempotent parts.
- **Read, never filled in:** values are taken only from the fields the
  source publishes per 100 g/ml, by FDC nutrient number and unit (energy
  208, else 958/957 with a note; carbohydrate 205, else 205.2 with a note;
  sugars 269 or 269.3; sodium 307 mg → g) or Open Food Facts' `_100g`
  fields. Nothing is derived (no salt from sodium), and allergens are never
  read from ingredient text. A value in an unexpected unit is left out with
  a note.
- **Using a record for a product** (`nutrition.manage`): values become a
  new DATABASE profile, unverified until a second person checks it
  (ADR-040), linked to the record; refused over a supplier-specification or
  lab profile and when the values fail the plausibility checks. Open Food
  Facts allergens become CONTAINS / traces MAY_CONTAIN only where nothing is
  known yet; a database never sets FREE_FROM, never overrides a statement,
  and contradictions (e.g. the product is declared free from milk but the
  record lists milk) are reported for a person to resolve. A Wikidata
  Arabic name fills a product's empty Arabic name only.
- **Licences:** FDC and Wikidata are CC0. Open Food Facts is ODbL 1.0
  (contents DbCL): attribution is shown on every record, and a database
  derived from it that is made public must be offered under ODbL — so the
  library is per organization and not republished.
- **Live lookup** (search the sources from the app) is not built: this
  environment cannot reach the hosts, and nothing is claimed without
  testing against the real services. File formats follow the sources'
  published documentation; validate against a real download when one is
  imported.

### ADR-042 Reports: waste, actual food cost and branch comparison — Accepted (M8a)

- **Only recorded data, no estimates or sample figures.** Reports are
  tables with exact amounts and CSV downloads; a ratio is shown only when
  both sides are known.
- **Waste** = write-offs net of their reversals; **stock differences** =
  manual adjustments and count differences net of reversals (a negative
  amount is stock found). Both at the ledger's stock value, by business
  date in the organization's time zone, by reason, product and warehouse.
  Movements with no known cost count as zero and are flagged.
- **Actual food cost** = cost of sales of sales imports (the stock value
  their recipe-based consumption used, ADR-036) ÷ their net sales. An
  import holds one cost for the whole file, so it counts in a period only
  when **all** its sales dates fall inside it; imports that straddle the
  boundary are listed, never split. Food cost % is shown only when every
  sales line has a net amount.
- **Branch comparison:** per branch, net sales, cost of sales, food cost %,
  waste, stock differences, and (cost + waste + differences) ÷ net sales.
  Monthly food cost % for the last 12 months uses imports within one month.
- **Access:** values need `inventory.valuation.view`, sales figures
  `sales.view`, each where the user holds them (a branch manager sees only
  their branch). No new permission.
- Not yet: cost per sales line (needed to split a file by day), theoretical
  vs. counted usage per product beyond the count differences, supplier
  price trends (purchase price history exists per supplier item, M3c).

### ADR-043 "Needs attention" instead of stored notifications — Accepted (M8b)

- What is waiting is **computed when the page is opened** from the current
  data, so it can never be stale or out of sync, and nothing is stored or
  sent. (Push or e-mail notifications need an e-mail provider, Q-10, and
  background jobs, ADR-008.)
- Items, each shown only to users who can act on it, at their sites:
  expired stock still available and stock expiring within 7 days
  (`inventory.view`); quarantine awaiting a decision
  (`inventory.quarantine.release`); products whose usable stock (available,
  not expired, not on recall hold) is below the reorder minimum
  (`purchasing.view`); purchase orders to approve that the user did not
  submit (`purchasing.approve`); requisitions waiting (`purchasing.manage`);
  submitted counts (`inventory.count.approve`); invoice exceptions entered
  by someone else (`invoices.manage`); overdue supplier invoices with the
  open amount (`invoices.view`); labels and nutrition/allergen data to
  verify, made by someone else (`labels.approve`, `nutrition.manage`); open
  non-conformances and overdue corrective actions (`foodsafety.manage`);
  active recalls (`recalls.manage`).
- Shown on the overview (first six) and on its own page, most urgent first.

### ADR-044 Pilot readiness: backups, integrity check, security baseline — Accepted (M8c)

- **Backups** are `pg_dump` custom-format files with a SHA-256 checksum
  (`pnpm db:backup`), daily and before every deploy, stored off the database
  host, encrypted and access-limited (they hold every tenant's data).
- **Restores** go only into a new, empty database (`pnpm db:restore`): the
  checksum must match, the target must have no tables, the tenant role is
  recreated, the restore is one transaction, and the integrity check runs
  after it. A live database is never overwritten; a single organization
  cannot be restored on its own (shared tables) — documented manual
  procedure instead.
- **Integrity check** (`pnpm db:verify`): RLS and policy on every tenant
  table, balances = ledger, values = ledger + revaluations + landed costs,
  no negative or over-reserved stock, all migrations applied. Counts only,
  never data. Run after restores and migrations and daily.
- **Drill** before the pilot and quarterly, recorded in docs/OPERATIONS.md.
- **Security baseline:** services check permissions even where a page
  already does; `frame-ancestors 'none'`, `base-uri`/`form-action 'self'`,
  `object-src 'none'` and HSTS in production. Restricting script sources
  needs per-request nonces and is left open, like password reset and 2FA
  (Q-10, Q-07) and an external penetration test — see
  docs/SECURITY_REVIEW.md.

### ADR-045 Central kitchen production — Accepted (M9a)

- A **PREPARATION** recipe can name the stock product it produces
  (`recipes.output_product_id`, CK: preparations only); its yield unit must
  convert to the product's stock unit.
- A **production order** (`PRD-`) fixes recipe, active version, site and
  planned quantity (yield unit). Completing it posts one `PRO-` PRODUCTION
  document: the ingredients of the planned quantity — gross, with waste, as
  for sales (ADR-036) — are taken FEFO from usable stock (never expired or
  recall-held; shortages refuse the whole batch), and the actual output
  enters stock with **exactly the value the ingredients took**
  (`costFromLines`, no rounding drift). Yield variance = actual − planned.
- **Lot rules:** a lot-tracked output gets a lot (default: the order
  number); its expiry is the product's shelf life from today, but never
  later than the earliest expiry of an ingredient lot used — an explicit
  later date is refused.
- **Genealogy** from the ledger: a produced lot lists the lots it was made
  from (ingredients without a lot are shown as gaps); an ingredient lot
  lists the batches it went into. (Recalls do not yet follow genealogy
  automatically: recall the output lots too.)
- Reversal only from the order (generic reversal refused), and only while
  the whole output is still in stock; cancel only while planned. Status
  transitions are enforced by a trigger.
- **Plan** per site: open branch requisitions for each output product (not
  yet ordered from a supplier) + topping up to the reorder maximum when
  stock would fall below the minimum − usable stock − already planned,
  rounded up to whole batches.
- Permissions `production.view` / `production.manage`, scoped to sites.

### ADR-046 Branch requests fulfilled from the central kitchen — Accepted (M9b)

- A submitted requisition line is met **either** by a purchase order line
  (M3c) **or** by a shipment from own stock (`purchase_requisition_lines.
shipment_id`, CK: not both). The buyer (`purchasing.manage` for the
  requesting site, `inventory.transfer` at the source) chooses the source
  warehouse; usable stock there is picked FEFO into one **draft shipment**
  to the requesting warehouse — dispatch and receipt then work as any
  shipment (ADR-026). Nothing is picked if a line is short.
- The requisition becomes partly or fully ordered either way; cancelling the
  shipment opens its lines again. The production plan (ADR-045) counts only
  lines met by neither.

### ADR-047 B2B customers, deliveries, sales invoices and receivables — Accepted (M9b)

- **Customers** (code, names, VAT number, payment terms). **Sales orders**
  (`SO-`): draft lines at net prices per unit with an optional VAT code (none
  = the default sales code), confirmed, then delivered in one or more
  deliveries; cancel only without deliveries.
- **Deliveries** take usable stock FEFO from the order's warehouse as a
  CUSTOMER_DELIVERY document (`DN-`, the delivery note number) with a new
  movement type, so B2B sales stay out of the restaurant food cost and
  waste reports. Cost of goods is recorded per line. Reversal only from the
  delivery and only while it has no invoice; generic reversal is refused.
- **Sales invoices** (`SI-`): one per delivery, at the order prices, VAT per
  line at the rate on the invoice date when the organization is VAT
  registered (ADR-037 rounding), due date from the payment terms; gross
  margin = net − cost of goods. Fixed once issued (trigger); cancel only
  without receipts. Output VAT appears in the VAT summary. The printout is
  not an e-invoice (ZATCA / ETA: POS4).
- **Receipts** (`RCT-`) applied to invoices earliest due first, voidable;
  customer balances and aging as for suppliers (ADR-039). Overdue customer
  invoices appear in "needs attention".
- Organization-level `b2b.view` / `b2b.manage` (B2B is run by head office).
- Not yet: customer credit notes and returns, price lists, credit limits,
  invoicing several deliveries at once, B2B journal export.

### ADR-048 Integration framework: connectors, signed webhooks, outbox — Accepted (M10)

- **Connectors** per organization, managed by owners and admins
  (`integrations.manage`). Two kinds in our own documented format
  (docs/INTEGRATIONS.md): an **inbound sales webhook** and an **outbound
  event webhook**. Named third-party connectors (POS brands, Xero, WhatsApp,
  OCR) are not built or listed until tested against the provider's real
  sandbox (ADR-022, PROJECT_PLAN M10).
- **Secrets**: one per connector, random, shown once; stored AES-256-GCM
  encrypted with `INTEGRATION_ENCRYPTION_KEY` (or a key derived from
  `AUTH_SECRET` by HKDF when unset), last four characters as a hint; never in
  audit records or logs. Rotation replaces it at once.
- **Signatures**: HMAC-SHA256 over `timestamp.body`, constant-time compare,
  5-minute window, both directions.
- **Inbound**: the connector is found by an unguessable public id (the only
  lookup before the tenant is known); then rate limit (120/min), active
  check, signature, mandatory Idempotency-Key, body validation. Sales are
  posted by the existing sales import (no second code path into the
  ledger) **as the connector's creator with their current permissions**;
  creating one requires `sales.import` on its warehouse. Every request is
  logged (`integration_events`: status, outcome, body hash and size, not
  the body); one ACCEPTED event per key (partial unique index), repeats
  return the first outcome.
- **Outbound**: a transactional outbox. `emitEvent` inserts
  `outbound_deliveries` in the same transaction as the business change
  (PO approved, goods receipt posted, sales invoice issued), one per
  subscribed active connector, unique per event, so an event exists exactly
  when the change committed. A worker (`pnpm integrations:deliver`) claims
  due rows with a lease (`FOR UPDATE SKIP LOCKED`), POSTs, and retries after
  1 min, 5 min, 30 min, 2 h, 12 h before FAILED; manual retry keeps the
  event id. At-least-once: receivers deduplicate on `X-FA-Event-Id`.
- **SSRF**: https only, no credentials in the URL, no redirects; host
  addresses in private/loopback/link-local/CGNAT/multicast ranges refused
  on save and on the IP dialled at send time (custom DNS lookup, no
  connection reuse), defeating DNS rebinding. A development-only flag
  allows private http targets.
- Payloads carry ids, numbers and totals only.
- Not yet: per-connector event filters beyond type, payload versioning,
  inbound formats other than ours, a job runner inside the app (the worker
  is a separate process, ADR-008).

### ADR-049 Approval matrix: branch layers then head office, each with its own limit — Accepted (Q-04, Q-12)

- **Decision (Q-04, refined):** purchase orders pass up to three **branch
  layers** and then a **head-office layer**. **Each layer has its own
  limit** and is required only when the amount is above it (0 = any
  amount; empty = layer not used). Example: branch 1 above 0, branch 2
  above 5,000, head office above 20,000 — a 3,000 order needs one branch
  approval, a 25,000 order all three. No applicable layer = approved on
  submit. Configured under Settings → Approvals (`approval_layers`); this
  replaces the single approval limit of ADR-023.
- **Decision (Q-12):** stock counts use the same matrix, configured
  separately; the amount is the **value of the differences** (Σ |counted −
  system| × average cost, base currency) at submission. Counts without
  differences need no approval. If a differing item has no known cost, every
  configured layer applies (never under-approve on unknown values).
- **Who signs:** branch layers need the approval permission
  (`purchasing.approve` / `inventory.count.approve`) granted for the
  document's own branch or warehouse — an organization-wide grant is head
  office and does not count; the head-office layer needs it
  organization-wide. Each step is a different person and never the
  document's creator or submitter (service check, unique index, database
  trigger). Branch Managers hold `purchasing.approve`.
- **Flow:** the chain is fixed at submission; steps are signed in order;
  the last one approves the order (and emits `purchase_order.approved`) or
  posts the count. Whoever may sign the current step may send it back with
  a reason (order → draft; count → open for recounting); resubmission starts
  a new round. Every signature is kept and audited. "Needs attention" counts
  only documents whose next step the user may sign.
- Not covered: delegation/holiday cover, approval of requisitions.

### ADR-050 Foreign-currency purchasing and exchange rates — Accepted (Q-05, Q-11)

- **Decision (Q-05):** purchase orders, receipts, supplier invoices,
  payments and credit notes may be in **USD, EUR, SAR, EGP, AED, KWD, QAR,
  BHD or OMR**, or the base currency. **Decision (Q-11):** the base currency
  stays fixed at creation; everything is also stated and reported in it.
- **Rates** (`exchange_rates`): base-currency units for one unit of a
  currency on a date, entered under Purchasing → Exchange rates or pasted as
  CSV (all rows checked first), by owners, admins and finance (`fx.manage`).
  A document uses the latest rate on or before its date, at most **7 days**
  old; otherwise it is refused (no rate is ever guessed). **No live rate
  feed is connected** or claimed; one can be added as a connector (ADR-048).
- **Each document keeps its own currency and the rate it used**, so later
  corrections never change posted documents:
  - supplier: default currency (null = base); last prices are kept in it;
  - order: currency (default the supplier's); at submission the rate and
    base total are fixed, and the **approval limits apply to the base total**
    (ADR-049);
  - receipt: the order's currency and the rate on the receipt date; **stock
    is valued at price × rate** (moving average stays in base, ADR-021).
    Landed costs stay in base currency;
  - invoice: currency (default the supplier's), receipt lines only in the
    same currency, VAT rounded to that currency's unit, **rate and base
    totals fixed when posted** (invoice date);
  - payment / credit note: currency (default the supplier's), rate on its
    date, base amounts; applied only to invoices in the same currency
    (service and database trigger). Each allocation stores the **realised
    exchange difference** = amount × (settlement rate − invoice rate)
    (positive = loss).
- **Reporting in base currency:** balances per supplier _and currency_ with
  a base equivalent (open invoices at their rates, unapplied settlements at
  theirs) and base totals; statements per currency; input VAT summary from
  base amounts; supplier price variance in base; the documents export
  carries currency, rate and base columns; the journal is in base currency
  with exchange differences posted to an exchange-difference account
  (required once any exists).
- Period-end revaluation: ADR-052; landed costs: ADR-053; B2B: ADR-054.
  Not yet: a live rate feed.

### ADR-051 Attachments: 3 MB, kept 3 years — Accepted (Q-08)

- **Decision (Q-08):** files up to **3 MB** each, **kept 3 years** from
  upload. After that a daily job (`pnpm attachments:purge`) deletes the
  content and keeps the record (name, size, SHA-256, dates).
- On purchase orders, goods receipts, supplier invoices, payments / credit
  notes and stock counts. Whoever may see the document may see and download
  its files; whoever may work on it (manage the order, receive, enter
  invoices, record payments, count) may add files. Nothing crosses
  organizations (row-level security and service checks).
- **Types:** PDF, JPEG, PNG, WebP, detected from the file's first bytes —
  never from its name or the browser. Names are cleaned (no paths or control
  characters) and get the detected extension. Downloads are always served
  as attachments with `nosniff` and a sandboxing CSP, so a file can never
  run as a page of this site.
- **Removal (assumption, to confirm):** only a mistaken upload, by its
  uploader, within one hour; otherwise files stay for the retention period.
  Records are fixed in the database (trigger) and the stored size must match
  the bytes.
- **Storage:** PostgreSQL (`attachment_contents`, apart from the metadata),
  so files are in the same backups and tenancy model; object storage can
  replace it after the hosting decision (Q-03). Server actions accept 4 MB
  bodies for this; other uploads keep their own lower limits.
- Virus scanning: ADR-055. Not yet: previews, attachments on other
  documents (food safety records, recipes).

### ADR-052 Period-end exchange revaluation — Accepted

- On a chosen date, each supplier's **open balance per foreign currency**
  (invoices − settlements, booked at the documents' own rates, as in the
  balances report) is valued at the rate on that date (same 7-day rule,
  ADR-050). The difference is an **unrealised** exchange gain or loss
  (+ = the payable grew = loss).
- Stored as a **revaluation** (`REV-`, `fx_revaluations` + lines: open
  amount, booked base, rate and its date, revalued base, difference),
  fixed by trigger, one per date unless cancelled (with a reason). By
  owners, admins and finance (`fx.manage`); visible to `invoices.view`.
- The journal export posts it on its date (exchange-difference account
  against payables) and **reverses it the next day**, so every period
  starts from booked values and realised differences (ADR-050) stay
  correct; the reversal appears in the period that contains the next day.
- Customer balances are revalued in the same run (ADR-056): their
  difference is kept apart (+ = the amount due grew = gain) and exported
  in the receivables journal.

### ADR-053 Landed costs in foreign currencies — Accepted

- A landed cost (freight, duty, insurance, handling, other) may be entered in
  any document currency (ADR-050); it is converted at the rate on the
  posting date and the **base amount** is allocated and posted to stock as
  before (ADR-028). The entered currency, amount and rate are kept on the
  charge (`landed_costs.currency`, `entered_amount`, `exchange_rate`,
  `rate_date`); amounts must fit the currency's unit.
- Allocation by value uses the receipt's own prices (one currency per
  receipt), so the shares are unaffected.

### ADR-054 B2B sales in foreign currencies — Accepted

- Customers have a default currency (null = base; USD, EUR, SAR, EGP or a GCC
  currency, ADR-050). Sales orders are priced in a currency (default the
  customer's). Deliveries are valued at cost in base currency as before.
- **Sales invoices** are in the order's currency: VAT and rounding in that
  currency's unit, the **rate on the invoice date** fixed with base totals
  (`net/tax/gross_amount_base`); **margin = net in base − cost**.
- **Customer receipts** have a currency (default the customer's), the rate on
  their date and a base amount; they settle only invoices of the same
  customer and currency (service and database trigger). Each allocation
  stores the realised difference = amount × (receipt rate − invoice rate)
  (+ = gain for receivables).
- Customer balances are per customer and currency with a base equivalent at
  the documents' rates and a base total; output VAT in the VAT summary is in
  base, each line at its invoice's rate.
- Revaluation of customer balances and the B2B accounting export: ADR-056.

### ADR-055 Virus scanning of attachments with ClamAV — Accepted

- When `CLAMAV_URL` (tcp://host:port of a ClamAV daemon) is set, every upload
  is streamed to clamd (`INSTREAM`) before it is stored. **Infected → refused**
  and nothing is stored (the attempt and signature name are audited);
  **scanner unreachable or erroring → refused** (fail closed), so no
  unchecked file slips in while scanning is configured. Clean files are
  stored as `CLEAN` with the scan time.
- When unset, files are stored as `NOT_SCANNED` and shown as "not
  virus-checked". Production should run clamd with current signatures
  (`freshclam`); docker-compose has an optional `clamav` service.
- Access is checked before scanning, so the scanner cannot be used by
  people who may not add files to the document.
- Verified against a real clamd 1.x in development with a local EICAR
  signature (the official signature download was blocked by the
  environment's network policy); CI uses a protocol stand-in unless
  `CLAMAV_TEST_URL` points at a daemon.

### ADR-056 B2B accounting export and revaluation of customer balances — Accepted

- **Accounts** (purchasing settings): customer receivables, sales, output
  VAT (when VAT registered), bank for customer receipts, and the exchange
  account (ADR-050).
- **Documents export** (B2B → balances): sales invoices and customer
  receipts of the period with document currency, rate, base amounts and
  the invoice's cost of goods.
- **Journal export** in base currency, balanced: invoice — Dr receivables
  gross, Cr sales net, Cr output VAT; receipt — Dr bank, Cr receivables,
  plus the realised difference (gain: Dr receivables, Cr exchange; loss the
  other way); revaluations — the customer differences on the date and
  reversed the next day. Cost of goods and stock are not journaled here,
  as for purchases (periodic approach, ADR-039).
- **Revaluation** (ADR-052) now includes open customer balances in foreign
  currencies (with `b2b.view`); each line is for one supplier or one
  customer (CHECK), and the run keeps payables and receivables totals apart.

### ADR-057 POS devices: tablets, web app and mobile app from one codebase — Accepted (Q-16)

- **Decision (Q-16):** the point of sale runs on **tablets, in the browser
  (web app) and on phones (mobile app)**.
- **How:** one responsive, installable web app (PWA) for the cashier screens:
  tablet layout first, phone layout for waiters and small counters, and the
  same pages in a desktop browser. It works offline with a local order queue
  that syncs idempotently when the connection returns (POS1c).
- **App stores:** iOS and Android apps are the same web app wrapped with
  Capacitor (POS1d), so there is one codebase and no feature drift. Building
  and publishing them needs Apple and Google developer accounts and a
  macOS / Android build machine, which this environment does not have; the
  wrapper is added and tested when those exist.
- **Printing (default until told otherwise):** 80 mm receipts printed from
  the browser print dialog; direct ESC/POS printing and cash drawers come with
  the native wrapper or a print bridge, tested on real hardware first.

### ADR-058 POS menu — Accepted (POS1a)

- **Menu categories** and **menu items** (code, names, category, order, VAT
  code). An **item** uses exactly one active **dish recipe** (its
  ingredients are used from stock when sold) or one **stock product** (with a
  quantity in its base unit, default 1). A **combo** is made of items (one
  level: no combo in a combo) and has its own price. Database CHECKs hold
  these rules too.
- **Prices** per **channel** (dine-in, takeaway, delivery), optionally per
  **branch**, from a date; append-only (trigger), entered including or
  excluding VAT according to the organization's setting at the time. The
  price in effect is the branch's own, else the all-branches one; no price on
  a channel = not sold there. Kept apart from recipe prices, which drive the
  food-cost report (ADR-032).
- **Modifier groups** (choose at least / at most) with **options**: a price
  change (may be negative; the line never goes below zero) and optionally a
  recipe or product used per option (quantity required).
- An item can be **withdrawn at a branch** (not offered or sold out) or
  archived everywhere. `menuForBranch` gives what a branch sells on a channel
  today, for the cashier app.
- Permissions: `menu.view` (organization-wide read, like recipes) and
  `menu.manage` (admins and operations managers).

### ADR-059 POS selling — Accepted (POS1b)

- **Registers** belong to a branch and use one of its warehouses for stock.
  A register has at most one **open shift** (unique index); the shift has an
  opening float, cash in / cash out with a reason, and is closed by counting
  the drawer: expected cash = float + cash sales − cash refunds + cash in −
  cash out; the difference is recorded. The shift page is the **X report**
  while open and the **Z report** once closed (sales by channel and method,
  VAT, voids, refunds, cash).
- **Orders** are counter service in POS1b: the device submits a complete,
  paid order. Its **id is generated on the device**, so a retry after a lost
  response returns the same order and never charges twice (the base for the
  offline queue, POS1c). Tabs, tables and kitchen tickets are POS2.
- The server **recomputes every price** from the menu (ADR-058) on the
  order's business date in the branch's time zone, checks options against
  their groups, and refuses the order if the total the cashier saw differs
  (`ORDER_PRICES_CHANGED`). An order time from the device must fall within
  the open shift.
- **VAT per line**: the item's code, else the recipe's, else the default sales
  code, at the rate on the business date; none when the organization is not
  registered. Base currency only (Q-11).
- **Payments**: cash (cash received ≥ amount, change recorded) or card
  ("external terminal" until POS3); payments must equal the total exactly.
- **Stock**: dish recipes are exploded per portion, products by their
  quantity, combos per component, options by their recipe or product, then
  used FEFO from the register's warehouse through a CONSUMPTION document. A
  sale is **never refused for missing stock and stock never goes negative**:
  what the system does not show on hand becomes a **shortfall**, listed under
  needs attention and posted from the shortfall page once the stock is
  recorded (its cost is then added to the order). A recipe without an active
  version, or one that cannot be exploded, refuses the sale.
- **Void**: `pos.void`, only while the order's shift is open and before any
  refund; the stock it used goes back (reversal of its documents, including
  shortfalls already posted), open shortfalls are cancelled. Voiding reverses
  inventory documents, so a custom role with `pos.void` also needs
  `inventory.view` at that warehouse (all system roles with `pos.void` have
  it).
- **Refund**: `pos.refund`, by line and quantity, paid from an open shift at
  a register of the same branch, cash or card, with a reason. Amounts are
  proportional to the line (the last part takes the remainder, so a line
  never refunds more than it charged). Food is not returned to stock.
- Sales records are fixed in the database: an order may only change its
  status, void and refund fields and cost; lines only their refunded
  quantity; payments, refunds and cash movements are insert-only; CHECKs
  hold the money arithmetic.
- **Reports**: POS sales count in the food cost report (orders by business
  date; net less refunds) and in the VAT summary (refunds reduce output VAT
  in the period they are paid).
- **Receipts** print from the browser at 80 mm (ADR-057). A receipt shows the
  VAT number and "simplified tax invoice" when registered, but it is **not a
  ZATCA or ETA e-invoice**: QR codes, signing and clearance are POS4.
- Permissions: `pos.sell`, `pos.void`, `pos.refund`, `pos.view` (scopable to
  a branch) and `pos.manage` (registers). A new **Cashier** role has
  `pos.sell` and `menu.view`; cashiers use the register's warehouse stock
  through `pos.sell` without being able to browse inventory.

### ADR-060 Cashier app offline — Accepted (POS1c)

- **Installable web app** (ADR-057): a web app manifest (standalone, icons
  including a maskable one) and a service worker, so the app installs from
  the browser on tablets, phones and desktops. Store apps remain POS1d.
- **Service worker scope is deliberately small**: build files
  (`/_next/static`, content-hashed) cache-first; the till page
  (`/o/…/pos/registers/…/sell`) network-first with the last copy used when
  offline; manifest and icons. Every other page and every API call goes to
  the network as usual. Cached till pages hold the menu and register name,
  never sales; they are deleted on the sign-in page (after sign-out).
- **Every paid order is saved on the device first** (IndexedDB) and then
  sent to `POST /o/<org>/pos/sync`; it leaves the device only when the
  server has it (or answers that it already does). Without a connection the
  cashier keeps selling; the screen shows online/offline, how many orders
  wait, and sends them oldest first every 15 s, when the connection returns
  or on "Send now". The device-generated order id makes every resend safe.
- The sync endpoint is a route handler, not a Server Action, so queued orders
  still send after a new version is deployed (and native apps can use it,
  POS1d). It uses the session cookie and accepts only same-origin JSON
  requests (Origin check and JSON content type) — a cross-site form can send
  neither.
- **Priced as the till saw it**: the device sends the time its menu was
  loaded (`menuAsOf`); prices created after it, and items, options,
  categories and modifier groups withdrawn after it, do not apply to that
  order. The menu time must fall within the order's shift (not before it
  opened, not after the order), so an old menu cannot be replayed to get old
  prices. The till reloads its menu every 5 minutes while idle.
- **Orders belong to the shift they were taken in**: the device sends its
  shift. An order taken before the shift closed but sent after is still
  recorded in that shift; the Z report keeps the expected cash recorded at
  the close and lists "orders sent after closing" and their cash separately,
  which explains the cash difference. An order timed after the close is
  refused. The register page warns when the device still holds orders for
  that register before the shift is closed.
- **Only the person who took the order sends it**: queued orders carry the
  cashier's user id; under another person's session they are not sent (the
  server also refuses them) and wait for that cashier to sign in again. A
  signed-out device keeps everything.
- **Refused orders are never dropped silently**: an order refused on its
  first send (nothing recorded) returns to the cashier with the reason, as
  before. One refused later (e.g. sold offline after the shift was closed
  elsewhere) is listed on the till with the reason, to retry or — after
  confirmation — discard.
- Not in POS1c: printing a receipt for an order still on the device (it can
  be printed once sent); background sync while the app is closed; stock and
  shortfalls are posted when the order reaches the server, not when it was
  sold; tax rates are taken by date only (a rate added later for the same
  day would apply).

### ADR-061 Store apps — Accepted (POS1d)

- **Capacitor 8 shells for Android and iOS** in `mobile/` (its own package
  and lockfile; the web app's dependencies are untouched). They load the
  hosted web app (`MOBILE_SERVER_URL`, https only) instead of bundling it:
  one code base, every deployment reaches the apps at once, and the POS1c
  service worker keeps the till offline. A bundled copy would need
  server-rendered pages to work without a server, which they do not.
- Capacitor rather than a Trusted Web Activity: one tool for both stores and
  room for native plugins the POS will need (receipt printers, cash drawer,
  card terminals — POS3).
- **iOS**: the web app's host is the app-bound domain
  (`WKAppBoundDomains`, `limitsNavigationsToAppBoundDomains`), which WKWebView
  requires for service workers. **Both**: only the web app's host opens
  inside the app; https only; no mixed content; web view debugging off.
- **Per build, never committed**: server URL, app id (permanent once
  published), version code/name. Placeholders (`app.example.invalid`,
  `com.example.foodambassador`) make debug builds possible; release builds
  refuse them.
- If the web app cannot be reached and nothing is cached, the app shows an
  offline page (English and Arabic) with "Try again".
- The apps add `FoodAmbassadorApp/1` to the user agent. The web app uses it
  for display only (never for access decisions): print buttons say where to
  print, because in-app web views have no print dialog.
- CI builds an Android debug APK and an unsigned iOS simulator build on every
  change under `mobile/`. Signing and store upload need the organization's
  developer accounts (docs/MOBILE_RELEASE.md) and are not automated yet.

### ADR-062 Tables and checks — Accepted (POS2a)

- POS2 is split: **POS2a floor and tables** (this ADR) and **POS2b kitchen
  display** (stations, routing, bump times, ready status).
- **Floors** belong to a branch and name the warehouse their kitchen uses;
  **tables** sit on a floor's grid (column, row) with a seat count. Set up
  with `pos.manage`.
- A **check** (tab) is opened at a free table (one open check per table,
  unique index) or with a name and no table (bar, pick-up). Waiters
  (`pos.tables`, new **Waiter** role) add items with seat, course (1–9),
  note and "hold"; **send** sends every unsent item not on hold; **fire
  course N** sends that course's items. Unsent items can be changed or taken
  back; a **sent item cannot change** (database trigger) — it is **voided**
  with a reason (`pos.void`), and what it used is **written off** as
  "prepared, not sold" (a WRITE_OFF in the stock ledger, so it shows with
  waste). Seats and notes may change until paid.
- **Paying** (`pos.sell`, at a register with an open shift in the check's
  branch) records an ordinary order (ADR-059) through the same engine, so
  prices, VAT, stock use, receipts, voids, refunds and reports are unchanged;
  order and order lines keep the check and check line they paid. Stock is
  used at payment, from the floor's kitchen warehouse. Ways to pay:
  everything left; chosen items and quantities; one seat's items (several
  receipts); split evenly = one order with several payments that add up to
  the cent. The check closes when every item not voided is paid. A retry
  with the same order id returns the same order and pays nothing twice.
- Prices: a check shows today's menu price; the order is priced when paid
  (and refused if the total changed since the screen was loaded).
- **Move** a check to a free table; **merge** a check into another of the
  same branch before anything is paid (guests added, items renumbered);
  **cancel** a check nobody paid once no sent item remains.
- Checks need the server (shared across devices); they are not queued
  offline like counter sales (ADR-060). The floor plan and the check screen
  refresh by themselves.

### ADR-063 Kitchen display — Accepted (POS2b)

- **Stations** per branch (code, name, target minutes 1–240, sort order);
  at most one **default** station per branch (partial unique index). Set up
  with `pos.manage`.
- **Routing**: a menu **item** route wins over its **category** route, which
  wins over the branch's default station; with none, the item makes no
  ticket (e.g. drinks served from the bar without a screen). One route per
  category and per item at a branch; setting a new one replaces the old.
- **Tickets** are created in the same transaction as the event that puts
  food in the kitchen: **sending** check items (ADR-062) and **paying a
  counter order** (ADR-059 — including orders sent later from an offline
  till, ADR-060, which reach the kitchen when they sync). One ticket per
  station per event; items keep name, quantity, options, note, seat and
  course as sent. Paying a check makes no ticket (its items were sent).
- Items **voided** after reaching the kitchen (a check item, or a voided
  counter order) stay on the ticket struck through, so the cook stops.
- **Kitchen screen** per station (`pos.kitchen`, new **Kitchen** role):
  open tickets oldest first, refreshed every 5 seconds; each shows the time
  waited against the station's target — warning from 75 %, late at the
  target. **Bump** marks a ticket ready (a second tap does nothing);
  **recall** brings the last bumped ticket back.
- **Status back**: a check item is "preparing" until every ticket holding
  it is bumped, then "ready"; the floor plan shows how many tickets each
  table has in the kitchen; the register's order list shows preparing or
  ready for counter orders.
- **Preparation times**: sent to bumped, per station — count, average,
  90th percentile and late tickets over the last 24 hours on the station's
  screen.
- Not in POS2b: a "served" step, item-level bumping, kitchen printers
  (needs hardware, Q-16), and push updates (screens poll).

### ADR-064 ZATCA e-invoicing for the point of sale — Accepted (POS4a; validation pending)

- **Q-17 decided: Saudi Arabia is the first market**, so POS4 builds ZATCA
  Phase 2 ("integration phase") first. POS4a covers **simplified** (B2C)
  documents from the point of sale; standard (B2B) invoices and clearance
  are POS4b.
- **Receipts** of an organization registered for VAT in Saudi Arabia carry a
  **QR code**: Phase 1 (seller name, VAT number, time, total, VAT as
  tag-length-value, base64) until the register's unit is onboarded, then the
  Phase 2 QR of the signed document (adds hash, signature, public key and
  the certificate's signature). The Phase 1 encoding reproduces ZATCA's
  published guideline example byte for byte.
- **One e-invoicing unit (EGS) per register**: a secp256k1 key (sealed with
  AES-256-GCM, never leaves the server) and a CSR with ZATCA's extensions
  (certificate template per environment; SN, VAT number, invoice types
  "0100", address, business category). Onboarding with the portal's OTP:
  compliance CSID → compliance checks with a signed sample invoice, credit
  note and debit note → production CSID. Each step is saved so a failure
  can be retried.
- **Documents**: once a unit is active, every paid order gets a signed
  **simplified tax invoice** (388), and every refund or void a **credit
  note** (381) referencing the invoice with the reason — in the same
  transaction. UBL 2.1 XML written directly in canonical form; invoice hash =
  SHA-256 of the document without UBL extensions, signature reference and
  QR; ECDSA over the hash bytes; XAdES signed properties; invoice counter
  (ICV) and previous-invoice hash (PIH) chained per unit with the unit row
  locked. Documents are immutable and never deleted (triggers).
- **Reporting** within 24 hours: `pnpm zatca:report` (scheduled) or "Report
  now"; 200 reported, 202 reported with warnings, 400 rejected (ZATCA's
  answer kept for review), anything else retried with backoff.
- Requires VAT registration in Saudi Arabia and the **Saudi riyal as base
  currency** (base currency is fixed, Q-11); otherwise refused.
- **Validation status**: the development environment's network policy
  blocks `gw-fatoora.zatca.gov.sa`, so nothing has been sent to ZATCA yet.
  Verified here: the Phase 1 QR against ZATCA's example, the CSR with
  OpenSSL (`req -verify`), signatures with the public key, and the
  application's flows against a simulated ZATCA. To verify before live use:
  the hash and signed-properties digest as ZATCA's validator computes them,
  line amounts and rounding rules (BR-KSA), exemption reason codes for
  zero-rated or exempt items, and the API responses. Use the developer
  portal or simulation environment until then.

### ADR-065 Card payments and settlement reconciliation — Accepted (POS3a)

- POS3 is split: **POS3a** (this ADR) needs no payment provider; **POS3b**,
  the terminal or gateway connection (payment sent to the terminal, result
  back, provider refunds), waits on **Q-15** (provider and terminals per
  market).
- **Card details** may be recorded on a card payment from the terminal slip:
  scheme (mada, Visa, Mastercard, American Express, other), terminal ID,
  approval code and the **last 4 digits only** — a database CHECK refuses
  anything else, so a full card number can never be stored (no card data in
  scope of PCI DSS). None of these are allowed on cash payments.
- **Tips** on card payments are charged on top of the order: they are not
  sales and carry no VAT; the shift report shows them separately (owed to
  staff). Cash tips are not recorded.
- Card **refunds** may record the terminal's refund reference.
- **Settlement reconciliation** (`payments.manage`): finance imports the
  acquirer's settlement file (CSV: date, approval code, amount; optional
  terminal and fee; up to 2 MB; the same file cannot be imported twice).
  Each settled line is matched to an unsettled card payment with the same
  approval code, the same terminal when both are known and within 2 days:
  equal amount (sale share + tip) = matched, otherwise "different amount";
  no candidate = "no such sale". A payment is paid out once (unique index).
  The period report shows card sales, tips, settled amount, fees,
  differences and card payments not settled (flagged after 3 days).

### ADR-066 Payments in Saudi Arabia: terminals by acquirer, pay-by-QR with Moyasar — Accepted (POS3b; Moyasar validation pending)

- **Q-15 decided (Saudi Arabia)** on the user's instruction to choose what
  fits best:
  - **In-store cards** use the mada terminal the merchant gets from its own
    bank or acquirer, recorded on the till with the slip's details (POS3a,
    ADR-065). This works with every Saudi bank now. A direct terminal (ECR)
    integration is added for the acquirer a restaurant actually uses (for
    example Geidea or the bank's provider) once its ECR specification and a
    test terminal are available — these protocols are per acquirer and not
    public, so none is built speculatively.
  - **Pay by QR at the table** (and later online ordering, POS5) uses
    **Moyasar**: Saudi, SAMA-licensed, mada, Apple Pay, STC Pay and cards,
    free sandbox, REST API with amounts in halalas.
  - **SoftPOS** (tap to pay on the Android app) is an option for later.
- Each organization saves its own Moyasar **secret key** (test `sk_test_` or
  live `sk_live_`, checked against the mode), sealed with AES-256-GCM and
  never shown again (`org.settings.manage`).
- On a check, "Pay by QR" creates a Moyasar invoice for everything left or
  chosen items (the server prices them and refuses a changed total), shows
  its QR and link, and checks it every 4 seconds. When Moyasar reports it
  paid — with the amount the link asked for — the payment is recorded on
  the check as a card payment (scheme and last 4 digits from Moyasar,
  reference `moyasar:<payment id>`) through the same check payment (ADR-062),
  with the order id fixed on the link so it is recorded once. A different
  amount or a payment that cannot be recorded keeps the reason on the link
  for a manager. An unpaid link can be cancelled here (the guest must not
  use it).
- **Validation status**: `api.moyasar.com` is blocked by the development
  environment's network policy; the client follows Moyasar's invoices API
  and is tested against a simulated Moyasar. Test with a Moyasar test key
  before going live.

### ADR-067 Discounts, promotions and coupons — Accepted (POS5a)

- **Promotions** take a percentage off chosen menu items or categories,
  optionally by channel, ISO weekday, a local time window at the branch
  (an end before the start runs past midnight) and dates. When several fit
  an item, the highest percentage applies; promotions do not stack.
- A promotion is **never edited, only archived** (database trigger): tills
  queue orders offline priced with the promotions they had loaded, so the
  server applies the promotions that were live at the order's `menuAsOf`
  (created before it, not archived before it), at the time each item was
  ordered — the order time at the counter, the time the item was added on a
  check (a happy hour still applies when the check is paid later).
- **Order discounts** come off the whole order after promotions: a
  **manual** percentage or amount needs the new permission `pos.discount`
  (administrators, operations and branch managers) and a reason; a
  **coupon** code (percentage or amount, dates, optional maximum uses) can
  be used by any cashier. One order discount per order; an amount larger
  than the order is capped at the order.
- The order discount is spread over the lines in proportion to what is left
  of each after its promotion (the last line takes the rounding), and each
  line's VAT is taken out of its discounted amount: VAT is charged on what
  the guest pays. Stored per line (`discount_amount`, `promotion_id`) and
  per order (`promo_discount`, `order_discount`, reason, coupon). Refunds,
  credit notes and the ZATCA invoice use the discounted line amounts
  (invoice line price = discounted net ÷ quantity).
- An order discounted to nothing takes **no payment** (it still uses stock,
  goes to the kitchen and is counted in the shift); any other order still
  needs payments equal to its total.
- The same pure rules (`modules/pos/discounts.ts`) run on the till and the
  server, so the till shows the total the server charges; a till that
  crosses a promotion's start or end between showing and paying is told to
  check the new total.
- Coupons are **checked online** when the cashier applies them and taken
  (locked, use counted) inside the order's transaction; codes are not sent
  to devices in advance. An order queued offline with a coupon that is used
  up by the time it syncs is refused and listed for the cashier.
- Pay by QR (ADR-066) applies promotions but no order discount.
- Shift X/Z reports show promotions and order discounts given.

### ADR-068 Customers, loyalty points and gift cards — Accepted (POS5b)

- A **customer** is a guest who gave a phone number (E.164; Saudi numbers
  may be typed as 05…). Cashiers find a customer by the exact number and
  may add one at the till (`pos.sell`); the customer list, edits, point
  corrections and erasure need `customers.view` / `customers.manage`
  (administrators, operations and branch managers, organization-wide).
- **Consent (PDPL):** agreement to receive offers is asked, never assumed,
  and stored with its time. **Erasure** removes name, phone and email for
  good and sets the points to zero; orders and the points ledger stay,
  anonymous. Audit entries record no personal data.
- **Loyalty** (one setting per organization): points per unit of currency
  paid (after discounts, whole points), the value of a point, and a minimum
  to spend. Points are kept in an insert-only ledger; the customer's
  balance is the sum and never below zero. Spending points is the order's
  discount (an amount off, exclusive with a coupon or manual discount), so
  VAT is charged on what the guest pays — to be confirmed with the
  customer's tax adviser before go-live. A void returns spent points and
  takes back earned ones; a refund takes back the refunded share of what was
  earned. Points already spent are not taken below zero.
- **Gift cards** are stored value, a liability: selling one is not a sale
  (no VAT, no stock) and its money is counted in the shift's cash or card
  totals; VAT is charged on the orders it pays for (multi-purpose voucher
  treatment — to be confirmed with the tax adviser). A card is spent as a
  payment (`GIFT_CARD`), alone or with cash or card; the balance is locked
  and checked in the order's transaction. A void puts the money back on the
  card; refunds are paid in cash or by card.
- The **code is a bearer secret**: 15 random digits and a Luhn check digit,
  shown once when sold, stored only as an HMAC-SHA256 with the integration
  key (so `INTEGRATION_ENCRYPTION_KEY` must not change once cards are sold)
  and the last 4 digits. Finance (`payments.manage`) sees the cards, what
  is owed on them, and can block a lost card. No expiry is applied (no
  rule was given).
- Customers, points, coupons and gift cards need the till **online**; such
  orders are sent at once and never queued on the device.
- ZATCA payment means: 48 card, 10 cash, 1 (not defined) when only gift
  cards paid or nothing was due.

### ADR-069 Delivery platform orders: plug-and-play adapters — Accepted (POS5c; native adapters pending platform specifications)

- **Q-18 decided:** HungerStation, Jahez and Keeta first, and any platform
  with the same concept through the same design.
- **What is public:** HungerStation's partner API and Jahez's integration API
  are given to integrators on request (Delivery Hero integration team;
  integration@jahez.net); Keeta publishes an Open Delivery–based API whose
  credentials follow an NDA. None of them could be read or tested from the
  development environment, so **no platform payload format is invented**.
- **Design:** a delivery connector (one per platform and register) receives
  signed, idempotent requests at its inbound address (ADR-048 checks,
  shared with the sales webhook). An **adapter** per platform turns the
  request into **canonical events** (`order.placed`, `order.cancelled`;
  docs/DELIVERY.md). Today every platform uses the canonical format —
  directly, or through integration middleware that many restaurants already
  use. A native adapter is one file implementing `parse` (and the platform's
  signature check) from its specification; it is marked native only after
  testing against the platform's sandbox. Everything after the adapter is
  shared.
- **Item mapping:** platform item ids → menu items, modifier ids → modifier
  options, per connector (`menu.manage`). An order with unmapped ids waits
  as NEEDS_MAPPING and lists them; mapping moves it to PENDING.
- **Accepting** (cashier with `pos.sell` at the register's branch, or
  automatically when set and possible) records a POS order whose id is the
  delivery order's (retry-safe): channel DELIVERY, the **platform's prices**
  (VAT included; our promotions do not apply), the restaurant-funded
  discount as the order discount, one payment `DELIVERY_PLATFORM` with the
  reference `<platform>:<order id>`, a kitchen ticket labelled with the
  platform and its code, stock, VAT and ZATCA as any order. Devices can
  never send a platform payment. A total that does not equal the items less
  the discount is refused with its reason. Rejecting needs a reason.
- **Cancellation by the platform** closes a waiting order, voids an
  accepted one while its shift is open, and otherwise marks it for a
  manager to refund.
- **Privacy:** only a first name or label is kept for the counter; no phone
  or address is stored.
- Platform money is shown apart in the shift report (owed by the platforms,
  not cash or card). ZATCA payment means for such orders: 1 (not defined) —
  to confirm when ZATCA validation runs.
- Not yet: telling the platform that an order was accepted, is ready or was
  rejected (needs each platform's API — a native adapter — or the
  middleware); menu sync to platforms; reconciliation of platform payouts.

### ADR-070 Online ordering and self-order kiosks, paid at the counter — Accepted (POS5d)

- An **ordering channel** is a public page for one branch with an
  unguessable address: a **web** page for pick-up (take away, or delivery by
  the restaurant) or a **kiosk** in the restaurant (eat in and/or take
  away). Set up by `pos.manage`; orders are placed under the creator's
  access (they must be able to open checks there), like connectors.
- A guest's order becomes a **named check** at the branch (source WEB or
  KIOSK, the guest's name, and for the web a mobile number to reach them).
  Prices, options and VAT always come from the server; an order larger than
  the page's limit, an item not on sale, or a channel the page does not take
  is refused and leaves nothing behind. A resend with the same key returns
  the same order.
- Staff see open guest orders (`pos.tables`): **accept** sends the items to
  the kitchen; **reject** cancels the check with a reason the guest sees. A
  channel may send orders to the kitchen at once (typical for kiosks).
- **Payment is at the counter**, as for any check (cash, card, gift card,
  pay by QR). Paying online before ordering waits until Moyasar is
  validated (ADR-066).
- The guest follows the order on a **status page** of its own (another
  unguessable address): received → preparing → ready (kitchen bumped) →
  collected, or cancelled with the reason.
- **Abuse limits:** 5 orders per 10 minutes per address on the web (60 on a
  kiosk), 300 per channel; a maximum order total per page; closing a page
  stops its address.
- **Privacy:** the guest's phone is kept only while the order is open and
  cleared when the check is paid or cancelled.

### ADR-071 Guest orders: online prepayment, pick-up times, promotions shown, manual ready — Accepted (POS5e; Moyasar validation pending)

- **Payment mode per page:** at the counter, online before ordering, or
  the guest's choice. Online payment uses the organization's Moyasar key
  (ADR-066) and a register whose open shift records it. The Moyasar invoice
  carries the guest's status page as its return address and expires after
  30 minutes.
- **The kitchen starts only after the payment is confirmed with Moyasar
  by the server** (the invoice is read back from Moyasar's API; the guest's
  return to the page proves nothing). It is then recorded once on the check
  as a card payment, and — if the page sends orders at once — goes to the
  kitchen; otherwise staff accept it.
- **Unpaid orders expire** after 30 minutes and are cancelled. An order
  whose payment reached Moyasar but could not be recorded (no open shift,
  another amount) is **never expired**: staff see the reason.
- A paid online order cannot be rejected: it is voided and refunded
  (refunds through Moyasar's dashboard until refunds are integrated).
- **Pick-up times:** a page may offer slots within its opening hours
  (local time at the branch, past midnight allowed), every 5–60 minutes,
  at least the preparation time from now, today or up to 7 days ahead; "as
  soon as possible" is offered while open. The server accepts only an
  offered slot (5 minutes' grace). Accepted orders for later are **held**
  and released to the kitchen at their preparation time before pick-up.
- **Fulfilment is separate from payment:** received → (scheduled) →
  preparing → ready → collected. Ready comes from the kitchen screens when
  every ticket is bumped, or from staff ("Ready") where there are none.
  An order paid at the counter is collected when paid; one paid online is
  marked handed over by staff. The guest's phone is cleared at hand-over.
- **Promotions on the guest page** use the same rules as the till and the
  check (ADR-067), at the time of ordering, so the guest sees the price the
  counter charges.
- Not yet: a Moyasar webhook (payments are confirmed when the guest
  returns or the staff list refreshes), refunds through Moyasar, slot
  capacity limits, SMS/WhatsApp notices.

### ADR-072 ZATCA standard (B2B) tax invoices with clearance — Accepted (POS4b; ZATCA validation pending)

- Sales invoices to businesses (B2B, ADR-044) are **standard tax
  invoices** in Saudi Arabia: each is sent to ZATCA for **clearance**, and
  ZATCA's cleared, stamped document — with its QR — is the legal invoice
  given to the buyer. Simplified invoices (B2C, POS) stay reported
  (ADR-064).
- A **back-office e-invoicing unit** (one per organization, not tied to a
  register) issues them: its CSR declares standard invoices ("1000"), and
  onboarding signs three standard samples (invoice, credit note, debit
  note) with a clearly labelled sample buyer. Its counter and hash chain
  are separate from the registers'.
- E-invoicing starts when that unit is onboarded; invoices before stay as
  they were.
- **Buyer details** on the B2B customer: VAT number (or CR number when not
  VAT registered) and, for Saudi buyers, the national address (street,
  4-digit building number, district, city, 5-digit postal code). An
  invoice to a buyer with incomplete details is **refused** (nothing is
  invoiced), since ZATCA would reject it.
- The XML adds the buyer party, the supply date (the delivery), the
  standard type (0100000), and VAT in SAR: invoices in another currency
  carry the VAT total in SAR as well (BR-KSA-68), from the invoice's
  exchange rate (ADR-054).
- **The invoice date is the day of issue** while e-invoicing (ZATCA's issue
  date is the moment of issue); backdated invoices are refused.
- Clearance runs right after invoicing; if ZATCA does not answer, the
  scheduled job retries with back-off ("Clear now" retries at once). A
  rejected invoice keeps ZATCA's messages and must be cancelled and
  reissued; the page says when an invoice is not cleared yet.
- A **cancelled** e-invoiced invoice is corrected by a standard credit note
  (cleared the same way); invoices are never deleted.
- Not yet: debit notes and partial credit notes for B2B (price corrections),
  and clearance switched off by ZATCA (HTTP 303 "reporting only") — handled
  as a retry today.

---

### ADR-073 Optional two-step sign-in with an authenticator app — Accepted

- Any user can turn on **two-step sign-in** (TOTP, RFC 6238: 6 digits,
  30 seconds) on _Security_ (`/account/security`). It is per user, not per
  organization: one sign-in reaches every organization the user belongs to.
  The setting is optional for now (Q-07); an organization-wide "required"
  switch can be added on top later.
- Built on Better Auth's `twoFactor` plugin. Turning it on needs the
  password; it takes effect only after the first code from the app is
  confirmed, so a mistyped setup cannot lock the user out.
- **Ten backup codes** are shown once at setup; each works once, in place of
  a code, when the phone is lost. Turning it off needs the password.
- Sign-in with the password then asks for a code before a session is made
  (`/sign-in/two-factor`). Code checks are rate-limited per IP (our counter
  and Better Auth's), and Better Auth locks the account's codes after
  repeated failures.
- The TOTP secret and backup codes are stored **encrypted** with the auth
  secret in `two_factors`, which the tenant role (`fa_tenant`) cannot read.
- Not covered: password reset still waits for an email provider (Q-10), so a
  user who loses both phone and backup codes is reset by an operator.

### ADR-074 Strict Content Security Policy with per-request nonces — Accepted

- Every page response carries a CSP whose `script-src` is
  `'self' 'nonce-<random>' 'strict-dynamic'`: only scripts carrying that
  request's nonce run, and they may load the app's own chunks. Inline event
  handlers, injected `<script>` tags in markup and `eval` (production) are
  refused, so an HTML-injection bug cannot run code.
- `src/proxy.ts` makes a fresh 128-bit nonce per request and sets the policy
  on the request (Next.js reads the nonce from it and stamps its own
  scripts) and on the response. All pages render per request already
  (ADR-004), so nothing is cached with a stale nonce.
- Other directives: `default-src 'self'`, `img-src 'self' data: blob:` (QR
  codes drawn in the browser), `connect-src`/`worker-src 'self'` (service
  worker, ADR-060), `object-src 'none'`, `frame-src 'none'`,
  `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`,
  `upgrade-insecure-requests` (production).
- Styles keep `'unsafe-inline'`: React `style` attributes (floor plan,
  recipe indents) cannot carry nonces; style injection cannot run code.
- The development server adds `'unsafe-eval'` (React's error overlay).
- Routes with their own, stricter policy keep it: attachment downloads send
  `default-src 'none'; sandbox` (ADR-051), so the proxy does not set the page
  policy on them (it would replace theirs).
- The static error page (`_global-error`) has no nonce; it still shows, but
  its "try again" button needs a reload.

### ADR-075 Delivery platform payout reconciliation — Accepted

- Platforms pay restaurants in batches, net of commission and fees. Finance
  imports each **settlement statement** (POS → Delivery orders → Payouts)
  for one platform connection, with its reference (unique per connection),
  the order period, the payment date and, optionally, the amount that
  actually reached the bank.
- One **canonical CSV** for every platform: `order_id, description, gross,
commission, fees, vat_on_fees, net`. Platforms' own statement formats are
  partner-only, so they are not guessed: the platform's export is renamed to
  these columns. Rows for the same order (an order and a later refund) are
  added together; rows without an order are adjustments and need a
  description. Every row must add up (net = gross − commission − fees − VAT
  on fees, to the cent) or nothing is imported.
- Each line is **matched** with the order received: matches, amount differs
  (more than 0.01 from our recorded total), order not received, cancelled
  order, never accepted, already paid by another statement, or adjustment.
  The statement also lists **accepted orders of its period that no
  statement pays for** (period days in the organization's time zone), the
  effective commission rate and bank minus statement.
- **Confirming** matches again (another statement may have been confirmed
  since), marks the orders it pays as settled — an order is settled by at
  most one line, enforced by a unique index — and fixes the statement (a
  database trigger refuses changes and deletion). Drafts can be deleted.
- Permissions: import, confirm and delete with `payments.manage`; view with
  that or `invoices.view` (the Finance role). Organization-wide.
- Not yet: posting commission and VAT on fees to the accounting export, and
  native statement formats per platform (with partner specifications).

### ADR-076 Hosted demo on Render (Frankfurt) — Accepted (demo only)

- A **demo** instance runs on Render from `render.yaml` (a Blueprint): one
  web service (Node 22, `next start`) and a managed PostgreSQL 16, both in
  Frankfurt, the closest Render region to Saudi Arabia and Egypt. The
  database accepts connections from Render services only.
- Before each deploy Render runs the migrations and the idempotent `[DEMO]`
  seed. Render runs everything with `NODE_ENV=production`, where the seed
  refuses to run, so the Blueprint opts in with `ALLOW_DEMO_SEED=true`; the
  seed also requires `SEED_PASSWORD` then, so no well-known password is online. `AUTH_SECRET` and `SEED_PASSWORD` are generated by Render; the demo
  users' password is read in the service's Environment tab and is not
  written to the logs. `APP_URL` defaults to the address Render assigns.
- Rehearsed here on an empty PostgreSQL 16 server whose user owns the
  database without being a superuser (as on managed PostgreSQL): migrations,
  seed, health and readiness checks, sign-in and tenant isolation pass. Not
  yet run on Render itself. The migrations create the `fa_tenant` role, so
  the database user needs permission to create roles.
- **Memory (2026-11-05):** the web service runs on Render's Standard plan
  (2 GB). Measured here, the app server uses about 350–500 MB once
  serving pages and the demo seed about 430 MB, too close to Starter's
  512 MB. The start and pre-deploy commands call `node`, `prisma` and
  `tsx` directly (an `npx` or `npm` wrapper costs about 80 MB each), and
  the server's heap is capped at 1.5 GB.
- **Build memory (2026-11-05):** Render stopped a build at its 8 GB build
  limit; here the build peaked at 4.5 GB with Next's in-process TypeScript
  pass running beside compilation, and build workers grow with the
  machine's cores. Render now runs the full `pnpm typecheck` first as its
  own step (about 2 GB; a type error still fails the deploy), then
  `next build` with `LOW_MEMORY_BUILD=1` (`next.config.ts`), which skips
  only its duplicate TypeScript pass and uses two workers. Nothing is left
  out: source maps stay on and the app is the same build. Measured here:
  about 4 GB at peak for the whole sequence. On that build the full E2E
  run passed 98 of 101; the three (two sign-ups on the cold server, one
  till discount) pass on rerun, the discount one three times in a row. Local, CI and Docker builds are unchanged.
- **Not production.** No real customer data goes on the demo. Production
  hosting and data residency stay open (Q-03); attachments are not
  virus-scanned there (no ClamAV), and payment, ZATCA and delivery
  integrations stay unvalidated.

### ADR-077 Brand look: red, white and black, Supy-style shell — Accepted

- The interface follows the brand logo (`public/brand/logo-en.webp`, and
  `logo-ar.webp` in Arabic — the logo follows the interface language): crimson
  red (`--primary #a3151b`, lighter red in dark mode) for actions, links
  and the active page; black for the sidebar; white cards on a warm light
  grey. Colours are CSS tokens in `src/app/globals.css`, so the whole app
  changes from one place; danger stays a distinct, outlined red.
- Layout modelled on Supy: a full-height black sidebar with the logo on a
  white tile, icons per section (lucide-react) and collapsible groups (the
  group of the current page opens by itself), and a slim white top bar with
  the organization switcher, language, user, Security and Sign out.
  Phones keep the menu button and show Security and Sign out as icons
  (their names stay for screen readers).
- Shared components (cards, tables, badges, buttons, inputs) were
  restyled in place, so every page follows without page-by-page changes;
  no business logic changed. Right-to-left (Arabic) uses logical
  properties, so the sidebar moves to the right.

### ADR-078 Overview dashboard, touch-friendly POS and a demo restaurant — Accepted

- **Overview dashboard.** Above the existing counts, users who may see
  sales get: net sales today, orders today, average ticket today, net sales
  for the last 14 days, a bar chart of net sales per business day, and the
  five best sellers by net. Users who may also see stock value get food
  cost %, waste and discounts for the same 14 days (from the food cost
  report). All figures come from paid POS orders in the warehouses the user
  may see, refunds deducted on the order's day; days without orders are
  zero, and nothing is estimated. The chart is server-rendered SVG (no
  script, no chart library) with a hidden data table for screen readers;
  days run left to right in both languages.
- **Touch-friendly POS.** Larger item tiles with the price in red, press
  feedback and a badge with the quantity already in the order (hidden from
  the button's accessible name), 44 px quantity buttons, tiles that size
  themselves to the space (no overflow on tablets), and a narrower order
  panel on tablets. The sidebar marks only the closest page as current.
- **Demo restaurant.** The `[DEMO]` seed adds, to Gulf Catering, an Olaya
  burger branch (`RUH-BRG`): Saudi VAT (ZATCA's published sample VAT
  number), seven menu items with kit products and opening stock, a till
  with an open shift, a grill station, a dining room with eight tables, a
  drinks promotion, loyalty points, a pick-up ordering page, and eight
  sample orders taken through the real till services. Idempotent.

### ADR-079 HR area: HRIS first, then phased capabilities — Accepted (HR1 built)

- One **HR** tab holds the eleven HR capabilities. The HR overview shows,
  for each, whether it is available, partly available or planned (with its
  phase); nothing planned is shown as if it worked.
- **HR1 (built): HRIS.** Departments (optional parent), employees
  (automatic number EMP-00001 or the organization's own, names in English
  and Arabic, nationality, national ID / iqama, job title, branch,
  department, manager, employment type, hire date, optional link to a
  sign-in account), status active / on leave / left, and employee documents
  (iqama, national ID, passport, work permit, health certificate, driving
  licence, contract) with expiry states — expired, expiring within 30 days,
  valid. Org chart from the reporting line; reporting loops are refused;
  someone who still manages people cannot leave until they are reassigned;
  rehiring clears the termination. Employees need not be users.
- **Access:** `hr.view` and `hr.manage`, both grantable per branch (a branch
  manager sees their branch's staff). ID and document numbers are personal
  data: only `hr.manage` for the employee's branch sees them, and they are
  never written to the audit log. Tenant isolation as everywhere (RLS +
  organization filters).
- **Phases:** HR2 time and attendance, leave and approvals (HR
  automation), onboarding checklists; HR3 recruitment and workforce
  planning (positions per branch); HR4 payroll — only after the country
  rules are confirmed (Q-20); HR5 performance, engagement and learning
  (training and food-handler certificates); HR6 HR analytics across the
  modules.

### ADR-080 Time and attendance: every way of clocking in — Accepted (HR2a built)

- All clock-in methods work side by side and end as the same immutable
  **punch** (in or out, time, branch, source):
  - **Branch tablet**: a secret link per tablet (switchable off); staff
    enter their employee number and a 4–6 digit **PIN** (stored with scrypt,
    set by HR, never shown). Wrong number and wrong PIN look the same; five
    wrong PINs lock it for 15 minutes; taps are rate-limited per tablet and
    address. Only active employees clock in.
  - **Phone**: staff whose account is linked to their employee record use
    "My attendance". If the branch has a location and radius (20–5000 m),
    the phone must be inside it; only the **distance** is stored, never the
    coordinates. The site's permissions policy allows location for itself.
  - **Fingerprint or face devices**: a connector per device (signed webhook,
    ADR-048) posting `{"punches": [{id, employeeNumber, at, kind?}]}`;
    repeats are ignored by the device's id, unknown numbers are reported.
    Vendor formats (e.g. ZKTeco) need their specifications; not built.
  - **HR**: adds a missed punch with a reason, or voids a wrong one with a
    reason. Punches are never edited (database trigger); both are audited.
- A tap or punch without a kind alternates with the employee's previous
  punch. **Timesheets** pair punches into sessions per local day (a night
  shift counts for the day it began) and flag a missing clock-out or
  clock-in instead of guessing; today's open clock-in is not an issue.
- Access: `hr.view` sees the board and history; `hr.manage` (per branch)
  sets PINs, tablets, locations and devices, adds and voids punches.
- Next in HR2: rosters and shifts (lateness, overtime), leave with
  approvals, onboarding checklists.

### ADR-081 Leave with approvals — Accepted (HR2b built)

- **Leave types** per organization (code, names, optional country, paid,
  uses a yearly entitlement). "Add common leave types" adds annual, sick,
  unpaid, Hajj, maternity, paternity, emergency, bereavement, marriage and
  exam leave — names and paid flags only, all editable. **Entitlement days
  are never preset**: they depend on the law (Q-20 countries) and the
  contract, and HR sets them per employee and year.
- **Balance** = entitlement − approved − pending days (types that use an
  entitlement). Days are calendar days, both ends included; a request lies
  within one calendar year (split otherwise); overlapping pending or
  approved requests are refused; requests beyond the balance are refused.
- **Requests** come from the employee ("My leave", linked account) or from
  HR for an employee. **Approval**: the employee's direct manager through
  their own linked account, or `hr.manage` for the branch. **Nobody decides
  their own leave**, whatever their role. Dates, type and days never change
  after the request (trigger); only the decision does.
- **Cancelling**: the employee or HR while pending; HR also after approval
  as long as the leave has not started. Every step is audited.
- Not yet: working-day counting per country weekend and public holidays,
  half days, carry-over and accrual rules (need the policy), attachments
  such as sick notes.

### ADR-082 Enterprise layer: organization = group, companies = legal entities, brands — Accepted (F1a built)

- Decided by the owner (D1): an **organization** is the group (tenant: users,
  roles, shared master data); a **company** is a legal entity of the group
  (code, trading and legal names, country, VAT and CR numbers); a **brand**
  groups branches commercially. Every **branch belongs to one company** and
  may carry one brand.
- Each organization has exactly one **default company** (partial unique
  index); new branches join it when no company is chosen, so every existing
  flow keeps working. New organizations get one at sign-up. The migration
  created one per existing organization from its current tax settings
  (country, VAT number) and ZATCA settings (legal name, CR) — blank where
  unknown, never invented — and assigned every branch to it.
- A branch **stays with its company** (its documents will carry the
  company, F1b). Companies are archived only with no active branches and
  never while default; archiving a brand clears it from its branches.
- **F1a limit:** companies share the group's base currency, VAT settings and
  e-invoicing (ZATCA seller). **F1b** moves currency, VAT and ZATCA to the
  company and stamps money documents with their company, enabling e.g. a
  Saudi company in SAR and an Egyptian one in EGP in one group, with
  consolidated reporting.
- Managed with `org.settings.manage`; RLS and composite tenant keys as
  everywhere; all changes audited.

### ADR-083 Company on money documents — Accepted (F1b step 1 built)

- POS orders, purchase orders, goods receipts, B2B sales orders, sales
  invoices and supplier invoices carry `company_id`. The **database sets
  it** on insert from the document's site (branch, or warehouse → branch,
  or delivery → sales order), so no code path can forget it, and a trigger
  refuses any later change. Existing documents were backfilled.
- **Supplier invoices** have no site: the user picks the billed company
  (default company when not chosen). A supplier invoice matches only
  receipts and orders of its own company — checked by the service (clear
  message) and by a database trigger (defence in depth). The receipts
  offered for matching are filtered by the invoice's company.
- The overview dashboard filters by company (sales and cost figures from
  the same company's branches; "whole group" by default).
- Prisma declares the column optional so inserts can omit it; the database
  column is NOT NULL and always filled by the trigger.
- **Next (F1b step 2):** VAT settings and the ZATCA seller per company
  (POS and invoices use their company's). **Step 3:** per-company currency
  with group consolidation through the exchange-rate tables — its design
  will be presented before building.

### ADR-084 VAT per company — Accepted (F1b step 2a built)

- **Codes stay shared, rates are per country.** `tax_rates.country` tags
  each rate with the country whose companies use it; existing rates were
  tagged with the organization's VAT country. A rate's uniqueness is now
  (code, country, start date), so Saudi 15 % and Egyptian 14 % live under
  the same `STD` code.
- **Each company has its own VAT registration** (`companies.vat_registered`
  with its country and VAT number; a database check requires both when
  registered). A company can be registered only in a country with VAT in
  force, with a number in that country's format, and once that country's
  rates exist (apply its preset on the VAT settings page first).
- **The default company's registration is the VAT settings page's**: saving
  VAT settings updates it, and the companies page does not edit its VAT
  fields. Applying a second country's preset adds that country's rates and
  leaves the group's VAT country unchanged.
- **Every VAT calculation uses the document's company**: POS orders and the
  till's menu (branch → company), supplier invoice lines (billed company),
  B2B invoices (sales order's company), sales imports (warehouse's branch).
  Recipe food-cost pricing and supplier credit notes (no document
  company yet) use the default company. A company that is not registered
  charges no VAT. The POS receipt shows the selling company's VAT number.
- New rates take a country (default: the group's VAT country), so a rate
  change in one country never reaches another country's companies.
- **Step 2b** (ADR-085): ZATCA seller settings and units per company.
  **Step 3:** per-company currency (ADR-086).

### ADR-085 ZATCA per company — Accepted (F1b step 2b built)

- **Seller settings are per company.** `zatca_settings` is keyed by
  (organization, company): each company registered for VAT in Saudi Arabia
  has its own legal name, CR number, national address, business category
  and ZATCA environment. Existing settings moved to the default company.
  The form starts from the company's legal name and CR number.
- **Every e-invoicing unit belongs to one company** (`zatca_devices.company_id`,
  set by the database): a register's unit takes its branch's company; the
  back-office unit is made for a chosen company, **one office unit per
  company**. A unit never changes company (trigger). The CSR carries that
  company's legal name and VAT number.
- **Documents use their company's unit and seller:** POS invoices and
  credit notes sign on the register's unit with the branch's company as
  seller; B2B standard invoices clear on the office unit of the sales
  invoice's company. Each unit keeps its own counter and hash chain, so
  numbering and chaining are per company (and per register).
- **Receipts** before onboarding carry the Phase 1 QR with the selling
  company's name and VAT number.
- A company not registered for VAT in Saudi Arabia cannot have a unit.
  ZATCA still needs the Saudi riyal as base currency (per-company currency
  is step 3).
- The ZATCA page shows one company at a time (company selector when the
  group has more than one).

### ADR-086 Currency per company — Accepted (F1b step 3 built: 3a, 3b, 3c)

Design approved 2026-11-02. Stock transfers are between branches in the same
country for now, so no inter-company transfer is built.

- **Each company keeps its books in its own currency** (`companies.currency`,
  the group's by default; a supported document currency). It can change only
  while the company has no stock and no money documents (service rule and a
  database trigger).
- **The context knows both currencies**: `groupCurrency` (the
  organization's) and `baseCurrency` (the currency a service keeps amounts
  in — the group's, or a company's via `companyContext` / `inCurrency`).
  Exchange rates stay stored against the group currency; `rateFor` in a
  company's currency uses the cross rate through the group currency, with
  the same no-guess rules (missing or stale rates are refused).
- **Stock** is valued in the warehouse's company's currency (warehouse →
  branch → company) and never moves between companies with different
  currencies (service check and database trigger on transfers and
  shipments).
- **Purchasing and payables (3b)**: orders default to the supplier's
  currency, else the company's; receipts, landed costs and supplier
  invoices book base amounts in the company's currency. Payments, credit
  notes and customer receipts belong to a company (default when not chosen)
  and settle only that company's invoices (service and database). Supplier
  and customer balances are per company and currency, each row's base in
  its company's currency. The FX revaluation, the VAT return and the
  accounting journals are per company, in its currency. Purchase-order and
  stock-count approval limits are in the group currency, so the totals are
  converted before choosing the approval chain.
- **Sales (3c)**: the till, online ordering, checks, payment links, sales
  imports, B2B orders and invoices work in the branch's (or warehouse's)
  company's currency. A menu price for all branches and option price
  changes are in the group's currency, so a branch of a company in another
  currency sells at its own branch prices and does not offer options that
  change the price. Loyalty points and fixed-amount coupons are valued in
  the group's currency: they are not spent there, and purchases there earn
  no points. Gift cards are in the selling register's company's currency
  and spent only in that currency (service and database).
- **Group figures are converted, never guessed** (`currencyConverter`):
  balances at the rate on the date (stock value today, balances on their
  "as of" date), flows at the average of the period's rates (sales, cost,
  waste). A currency without a usable rate is left out and named on the
  page. One company's figures stay in its own currency (overview and food
  cost by company, one warehouse's valuation, per-company VAT and
  journals). Recipe costs are in the group currency.
- **ZATCA** needs the company's currency to be SAR (no longer the group's).
- **Known limits:** card settlement files and delivery payout
  reconciliation are organization-wide and assume one currency per file;
  the supplier "last price" is kept in the supplier's currency or, without
  one, as entered. Per-branch prices for modifier options and loyalty in
  several currencies are not built.

Revised (2026-11-26): the database check that fixes a company's currency once it has stock or documents (`company_currency_fixed`) now filters each lookup by the company's organization first. It uses the organization-leading indexes instead of scanning every organization's orders, receipts, invoices and stock ledger.

### ADR-087 Job runner and notification centre — Accepted (F2a built)

- **Jobs live in PostgreSQL** (`jobs`): no new infrastructure. A worker
  (`pnpm jobs:run`, every minute from a scheduler or `--watch`) first adds
  the recurring jobs that are due — webhook delivery every minute, ZATCA
  reporting every 10 minutes, the attachment purge daily, and each
  organization's attention digest once a day after 06:00 local time — then
  claims due jobs one at a time (`FOR UPDATE SKIP LOCKED`, so several
  workers can run), runs each outside the claim and records counts only.
  Dedupe keys make scheduling idempotent. Failures retry after 1 min, 5 min,
  30 min, 2 h, 12 h; when the attempts are used up the job is FAILED and the
  organization's administrators are notified. A job left RUNNING for 15
  minutes (a crashed worker) is queued again. The existing scripts
  (`integrations:deliver`, `zatca:report`, `attachments:purge`) still work
  on their own.
- **Notifications are written in the same transaction as the change**, so
  one exists exactly when its change does (an invoice exception, which is a
  refusal, is notified in its own transaction once per invoice).
  Recipients come from the same grants that let them act: approvers at the
  required level and site (the approval matrix), HR for the branch or the
  direct manager for leave, invoice managers for exceptions, administrators
  for failed jobs — never the person who acted. Kinds: purchase order
  waiting / approved / sent back, stock count waiting / posted or sent
  back, leave requested / decided, invoice exception, daily attention
  digest, job failed.
- **Each user chooses the kinds** they get (all on by default). The bell in
  the header shows the unread count; opening a notification marks it read
  (only the user's own) and goes to the record. Messages carry only values
  the recipient may already see (document numbers, dates, counts; an
  employee's name for their approvers).
- **In-app only.** Email, SMS and WhatsApp adapters wait for the provider
  decision (D2); nothing is sent outside the app.

### ADR-088 Global search — Accepted (F2b built)

- **One box in the header** (a search icon on small screens) opens the
  search page with results grouped by kind: products (SKU, English or
  Arabic name, barcode), suppliers, B2B customers (code, name, VAT
  number), guests (name or phone — "050 777 1234" finds +966507771234),
  employees (number, name, job title), recipes, menu items, lots,
  purchase orders, goods receipts, supplier invoices (our number or the
  supplier's), sales orders and invoices, POS orders and stock documents.
  Up to six hits per group, each linking to its page.
- **Same permissions as the pages**: a group is searched only when the
  user holds the permission its page needs, and documents and employees
  only at the branches and warehouses where they hold it. Row-level
  security keeps other organizations out as everywhere else.
- **In the database**: "contains" matching (case-insensitive) with
  PostgreSQL trigram indexes (`pg_trgm`) on the searched names, codes and
  numbers — no separate search service to run or keep in sync. Queries
  are 2–80 characters.
- Not built: saved filters / saved views (the audit's `saved_views`),
  ranking beyond "newest first / by code", search inside free text such
  as notes.

### ADR-089 Excel and PDF exports — Accepted (F2c built)

- **Excel from the same rows as CSV.** Every CSV export (products, stock,
  valuation, waste, food cost, payables and receivables documents and
  journals) can be downloaded as `.xlsx` (`?format=xlsx`, an "Excel"
  button beside each CSV link). The workbook is built from the CSV the
  export already produces, so the two can never disagree. Amounts and
  quantities become numbers; identifier columns (codes, SKUs, numbers,
  references, phones, VAT and account numbers) and values with leading
  zeros or more than 15 digits stay text. Import templates stay CSV.
- **PDF documents made on the server** (pdfkit, no browser): the purchase
  order for the supplier and the B2B sales invoice for the customer, with
  the issuing company's letterhead (its e-invoicing seller name, national
  address, VAT and CR numbers — ADR-082/085), the other party, details,
  lines, totals, notes and page numbers. They are read through the same
  services as their pages, so the same permissions apply. Where ZATCA
  e-invoicing applies, the cleared XML stays the legal invoice and the PDF
  is its readable copy (said on the PDF).
- **Arabic**: DejaVu Sans (redistributable, licence in `assets/fonts`) is
  bundled; pdfkit shapes Arabic and orders right-to-left words. Spaces
  between Arabic words are kept as no-break spaces (pdfkit drops plain
  ones), and a label and its value are separate cells — pdfkit misplaces
  punctuation and spaces when Arabic and numbers share a line. Page
  numbers are "1 / 2". Labels follow the user's language.
- Not built: PDFs of other documents (statements, receipts of goods,
  delivery notes) and scheduled report e-mails (need the email provider,
  D2). The existing print pages remain for everything else.

### ADR-090 REST API v1 — Accepted (F2d built)

- **Read-only, versioned** at `/api/v1`, described by a hand-written
  OpenAPI 3.1 document at `/api/v1/openapi.json` (a test checks that every
  described path is served). Resources: companies, branches, warehouses,
  products, suppliers, stock on hand, purchase orders (list and one),
  supplier invoices, B2B sales invoices and POS orders. Writes wait:
  every write in the system is audited against a named person, and API
  writes need that settled (who acts, approvals, idempotency) first.
- **API keys** (`api_clients`): created under Settings → API keys by
  people who manage integrations, with a name, read scopes
  (`sites:read`, `products:read`, `suppliers:read`, `stock:read`,
  `purchasing:read`, `invoices:read`, `sales:read`) and optionally one
  company. The key (`fa_<prefix>_<secret>`) is shown once; only the
  SHA-256 of the secret is stored, compared in constant time. Keys are
  revoked, never deleted; creation and revocation are audited; the last
  use is recorded (at most once a minute).
- **Same rules as the pages**: a key's scopes become read permissions;
  every query runs in the organization's row-level-security transaction;
  a company-limited key sees only that company's documents and sites.
  600 requests per minute per key (429 with Retry-After).
- **Contract**: JSON; amounts and quantities as decimal strings; dates ISO
  8601; cursor pages (`limit` up to 200, `after` = the previous page's
  `nextCursor`, ids are time-ordered); errors `{error: {code, message}}`
  with 401, 403, 404, 429. Changing a shape means a new version.

### ADR-091 Supplier compliance — Accepted (C1a built)

- **Status.** A supplier is `PENDING_APPROVAL`, `APPROVED` or `BLOCKED`.
  Existing suppliers are approved. A new setting under Settings →
  Purchasing, "New suppliers need approval" (off by default, so nothing
  changes for organizations that do not want it), makes new suppliers wait.
  Approval needs the new permission `suppliers.approve` (Administrator,
  Finance) and is never given by the person who added the supplier —
  refused by the service and by a database check. Those who may approve
  are notified (`SUPPLIER_APPROVAL_NEEDED`) and see it under Needs
  attention.
- **What the status stops.** An order to a blocked supplier cannot be
  created or moved to it. An order to a supplier waiting for approval can
  be prepared but not submitted or approved. Blocking also stops approval
  of orders already waiting. Receiving against orders already approved,
  supplier invoices and payments are **not** stopped: goods that arrive
  must be recorded, and amounts owed must still be settled. Blocking needs
  a reason; who, when and why are kept (database check). Lifting a block
  returns the supplier to approved, or to waiting if it was never
  approved and approval is required.
- **Licences and certificates** (`supplier_documents`): commercial
  registration, VAT certificate, municipality licence, food safety (e.g.
  HACCP), halal, ISO, insurance, contract, other (with a title); number,
  issue and expiry dates, files through attachments (ADR-051). A document
  marked **required to buy** must have an expiry date; while it is
  expired, orders cannot be submitted or approved (`SUPPLIER_DOCUMENT_EXPIRED`,
  naming the date). Documents are flagged 30 days before expiry (the HR
  document window, ADR-079) under Needs attention, and so in the daily
  digest (ADR-087). Renewal edits the dates; removal archives; both audited.
- **Bank accounts** (`supplier_bank_accounts`): IBAN (shape, country
  length, ISO 13616 mod-97 check) or an account number with a SWIFT/BIC.
  The number is stored encrypted (AES-256-GCM with the connector key,
  ADR-048) with only its last four characters in clear; it never enters
  the audit log. It is shown masked to those who add, verify or pay
  accounts; the full number is shown on request to those with the new
  permission `suppliers.bank.manage` (Administrator, Procurement,
  Finance) or `payments.manage`, and each look is audited. Account details
  never change after saving (database trigger): a change is a new account
  and the old one archived. A new account is marked verified only by
  someone other than the person who added it (service and database
  check); approvers are notified at once (`SUPPLIER_BANK_ACCOUNT_ADDED`),
  since a changed bank account is the usual supplier-payment fraud.
  Payments do not yet record which account was paid.
- **API**: suppliers carry `status` (ADR-090).

### ADR-092 Requests for quotation — Accepted (C1b built)

- **Flow.** A buyer (`purchasing.manage` at the warehouse) creates a
  request for quotation for one warehouse — title, quotes wanted by, goods
  needed by, note — adds lines (product, quantity, unit that converts to the
  product's base unit; one line per product) and the suppliers to ask
  (never a blocked one, ADR-091; one waiting for approval may quote). "Mark
  as sent" fixes lines and suppliers. Nothing is e-mailed (no provider, D2):
  each supplier's PDF, on the company letterhead and without prices, is
  downloaded and sent by the buyer. Statuses: draft → sent → awarded, or
  cancelled with a reason.
- **Quotations** are entered by a buyer as received, one per supplier
  (corrections replace it, audited): currency (default the supplier's),
  the supplier's reference, quotation date, valid until, lead time, and per
  line a unit price per the requested unit (empty = not quoted) and
  optionally a smaller quantity offered. The supplier's file is attached
  (ADR-051). The database refuses a quotation from a supplier not asked and
  a price for another RFQ's line.
- **Comparison** is in the warehouse's company currency (ADR-086): each
  offer's cost for the requested quantity at today's rate. Offers in a
  currency without a rate are shown but not compared, and the missing
  currencies are named — never guessed. Expired quotations are shown and
  cannot be awarded. The lowest valid offer per line is marked; per
  quotation, the total and whether it covers every line in full.
- **Award.** For each line the buyer picks one offer or none. Choosing an
  offer that is not the lowest valid one, or when another valid offer
  could not be compared, needs a written reason, kept on the line. One
  draft purchase order per supplier is created at the quoted prices in the
  quotation's currency (quantity: as requested, or less if less was
  offered), linked to the quotation; the order then follows the approval
  matrix (ADR-049) and the supplier checks (ADR-091) as any other. The RFQ
  is closed as awarded; unawarded lines are not ordered.
- **Not yet:** a supplier portal or e-mailing the RFQ (needs D2), sealed
  bids, a minimum number of quotes, and splitting one line between
  suppliers.

### ADR-093 Purchase order revisions — Accepted (C1c built)

- **When.** An approved order — before or after goods arrive — that needs
  changing (quantity, price, expected date, an extra line, a line dropped)
  is revised, not edited in place. "Start revision" needs a reason and
  `purchasing.manage` at the warehouse.
- **What happens.** The current version (header and lines, as approved) is
  kept in `purchase_order_revisions` with the reason, who and when; the
  order goes back to draft as revision n + 1. Receiving waits until it is
  approved again (invoices for goods already received go on: their order
  price cannot change): resubmission runs the approval matrix
  (ADR-049) and supplier checks (ADR-091) on the new total, as any order.
  Once approved, its status follows its receipts (approved, part-received
  or received — an order cut down to what arrived is complete).
- **Limits.** A revision keeps the supplier, warehouse and currency (a
  different one is a new order). A line with goods received keeps its
  product, unit and price — receipts and invoices were valued at that
  price — cannot be removed, and cannot be ordered below what was received
  (or below its old quantity when more was accepted within the tolerance).
  The database enforces the same: a trigger on order lines, versions kept
  only for the order's current revision, and revisions one step at a time.
- **If the revision cannot go ahead** (e.g. the supplier is blocked): an
  order with nothing received can be cancelled; a part-received one can be
  closed from the revision draft.
- **History.** The order page lists every revision with its reason and
  what changed (lines added, removed, quantity and price changes, expected
  date, total). The PDF and the approval webhook carry the revision number;
  the buyer sends the new PDF to the supplier (no e-mail yet, D2).

### ADR-094 Supplier returns — Accepted (C1d built)

- **What.** Goods sent back to a supplier after they were accepted (a
  quality problem found later, damage, expiry, wrong item, a recall, too
  much delivered). Refusals at the door stay on the receipt (rejected
  quantity, ADR-023); a supplier return is its own document, `RTS-YYYY-n`.
- **From receipts.** A return is started from a posted receipt (the "Return
  goods" button) and may take lines from any posted receipt of the same
  supplier, warehouse and currency. Each line keeps the receipt line's
  product, lot, unit and charged price; the quantity cannot exceed what was
  accepted less what earlier posted returns sent back. The line says whether
  the goods come from available stock or quarantine. Expired and
  recall-held lots can be returned.
- **Posting** (`purchasing.receive` at the warehouse) takes the goods out of
  stock in the inventory module: one `SUPPLIER_RETURN` document with
  `RETURN_TO_SUPPLIER` entries from the receipt's location, valued at the
  warehouse's average cost like any issue (ADR-021). The expected credit is
  quantity × charged price, excl. VAT, in the receipt currency; any gap
  between that and the stock value is the price variance of those goods.
  Returns are serialized per supplier, and the database refuses returning
  more than was accepted.
- **Credit.** Someone with `invoices.manage` links the supplier's credit note
  (recorded under Payables, ADR-039; same supplier and currency — database
  check). The return is then credited. Posted returns without a credit note
  appear under Needs attention.
- **Reversal.** If the supplier refuses the goods, a posted, uncredited
  return is reversed from its page: the stock comes back as it left
  (inventory reversal) and the quantity becomes returnable again. The
  generic ledger reversal refuses return documents, and a receipt with
  posted returns cannot be reversed.
- **Return note** PDF for the supplier, on the company letterhead, with
  receipts, lots and prices.
- **Not yet:** a return reduces neither the quantity that can be invoiced
  nor the supplier's balance by itself — the credit note does; returning
  goods that were moved to another location (the return takes them from the
  receipt's location); supplier collection and transport documents.

### ADR-095 Spend and purchase price variance — Accepted (C1e built)

- **Source: what was received.** Both reports read posted receipts'
  accepted lines (reversed receipts drop out), valued at the price charged
  and the receipt's own exchange rate — the same value the stock took
  (ADR-050/086) — less goods returned in the period (ADR-094, at the
  receipt's price and rate, dated when posted). Supplier invoices are not
  the source: they can lag, and the 3-way match already ties them to these
  receipts (ADR-038). Amounts exclude VAT.
- **Currency.** One company's report is in its currency; the group's is
  converted at the period's average rates (as food cost, ADR-086).
  Currencies without a rate are named and left out, never guessed.
- **Spend** (Reports → Spend): received, returned and net by supplier (with
  share and the amount paid over order prices), by product category (with
  the number of suppliers; categories bought from one supplier are marked
  single source), by branch and by month; the top five suppliers' share of
  net spend.
- **Price variance** (Reports → Price variance): per receipt line,
  (charged − ordered price) × accepted quantity at the receipt's rate —
  paid over and under order prices, net, by supplier and as a share of its
  spend, and the lines off the order price (largest first, linked to the
  receipt). And per product, the average price per base unit against the
  previous period of the same length, for products bought in both, with
  the impact on the quantity bought now. No standard cost is invented: the
  baselines are the approved order price and the price actually paid
  before.
- **Who.** Anyone with `purchasing.view`, for the warehouses where they
  hold it. CSV and Excel exports.
- **Not yet:** spend from invoices or payments, budgets per category,
  contract price compliance.

### ADR-096 HACCP plans — Accepted (C2a built)

- **Plan.** Per product or process (code, name, scope and description,
  intended use, team), for one branch or the whole organization. Process
  steps in order; hazards at each step — biological, chemical, physical,
  allergen — with likelihood and severity scored 1–5 by the team (the
  product is shown as the risk; no threshold is assumed) and whether the
  team judges the hazard significant.
- **Decision tree.** The Codex Alimentarius HACCP decision tree (Q1 control
  measures exist? Q2 step designed to eliminate or reduce? Q3 could
  contamination reach unacceptable levels? Q4 will a later step remove
  it?). As in ISO 22000, a significant hazard not controlled at a CCP is an
  OPRP, and one that is not significant is left to the prerequisite
  programmes (PRP). A significant hazard with no control measure blocks
  approval (the step must change). The team may classify differently from
  the tree only with a written reason (service and database check).
- **Control points.** Every CCP and OPRP needs a critical limit (text, and
  optionally a measurable minimum / maximum with unit), monitoring (what,
  frequency, who), the corrective action and verification, and records
  kept. A control point can be monitored by the branches' temperature
  checkpoints (ADR-035); a checkpoint is accepted only if its alarm limits
  lie inside the critical limits (°C), so a breach is always flagged.
- **Deviations → corrective action.** A reading out of spec at a checkpoint
  that monitors a control point of an approved plan opens a **HIGH**
  non-conformance, linked to that control point, titled as a CCP / OPRP
  deviation and carrying the critical limit and the planned corrective
  action; the corrective-action workflow is the existing one (ADR-035). The
  plan page shows the open deviations and, per checkpoint, the readings of
  the last 30 days and how many were out of limits.
- **Approval and versions.** A plan is a draft until approved by someone
  other than its author, with a future review date; approval is refused
  while anything is missing (steps, hazards, tree answers, control
  points). Approved plans are fixed (database trigger). A change is a new
  version — a full copy, edited as a draft — and its approval supersedes
  the old one; one approved and one draft version per code at a time.
  Plans due for review appear under Needs attention. The plan prints as a
  PDF table.
- **Who.** `foodsafety.view` to see; `foodsafety.manage` at the branch (or
  organization-wide for an organization plan) to edit and approve.
- **Not yet:** monitoring by checklist items; document control, audits,
  complaints, calibration and the compliance score (rest of C2).

### ADR-097 Document control — Accepted (C2b built)

- **Documents**: policies, standard operating procedures, work
  instructions, forms, manuals, other — a code, a title, one branch or the
  whole organization. The text is held in **versions**; a file (a scanned
  form, a diagram) can be attached to a version while it is a draft
  (ADR-051).
- **Lifecycle.** A version is written as a draft and approved by someone
  other than its author (service and database check), with the date it
  takes effect (today or later) and a review date after it. Approved
  versions never change (database trigger); a change is a new version,
  copied from the one in force, which stays in force until the new one is
  approved and supersedes it. One draft and one approved version per
  document at a time. A document no longer used is **withdrawn** with a
  reason — kept with all its versions, no longer listed as in use.
- **Reading.** Anyone who may see a document confirms they have read the
  version in force; each new version needs reading again. The page lists
  who confirmed and when; the list "to read" and Needs attention show what
  each person has not yet read; documents whose review date has come appear
  for food safety managers.
- **Who.** As HACCP plans (ADR-096): `foodsafety.view` to read (at the
  branch, or anyone for an organization document), `foodsafety.manage` to
  write, approve and withdraw.
- **Not yet:** assigning documents to roles that must read them, links from
  HACCP control points and checklists to their SOPs, rich text.

### ADR-098 Audits and customer complaints — Accepted (C2c built)

- **Audits** (`AUD-`): internal, certification / external, authority
  inspection or customer audit of one branch — auditor, scope, planned
  date. Findings are recorded while it is open: observation, minor, major,
  critical, with the requirement concerned. A minor finding opens a MEDIUM
  non-conformance, a major one HIGH, a critical one CRITICAL, at once and
  linked to the finding (ADR-035); an observation opens none. The audit is
  completed with the date it was carried out (not in the future) and the
  auditor's own result as given (a grade or score — nothing is computed);
  an audit with no findings may instead be cancelled with a reason. A
  completed or cancelled audit and its findings never change (database
  triggers). Planned audits past their date appear under Needs attention.
- **Complaints** (`CMP-`): branch, when received, channel (in person,
  phone, e-mail, website/app, delivery platform, social media, other),
  category, what happened, the order reference, and the product and lot
  when known (the lot is matched to the product's lots and linked to
  traceability). Customer name and contact are optional and kept out of
  the audit log. **Foreign object, illness and allergen** complaints open a
  HIGH non-conformance in the same transaction (database check: they always
  have one); others can open a MEDIUM one on request. Staff who record food
  safety log complaints; managers investigate and resolve (resolution and
  what the customer was told or given). Open complaints appear under Needs
  attention.
- **Not yet:** audit checklists and scoring templates, scheduling recurring
  audits, complaint trends by product and branch (C4), notifying customers.

### ADR-099 Equipment, calibration and maintenance — Accepted (C2d built)

- **Equipment** per branch: code (unique at the branch), name, type
  (thermometer or probe, fridge, freezer, oven, hot holding, scale,
  dishwasher, extraction, other), serial number, location, optionally the
  temperature checkpoint it is or measures (same branch). Calibration and
  maintenance intervals in days are set by the organization — none are
  assumed; empty means not planned. Status: in service, out of service
  (with a reason), retired (with a reason).
- **Calibrations** are evidence: who, when, method, certificate number,
  files (ADR-051); never changed (insert-only). When measured — reference
  value, reading and allowed deviation — the result follows from the
  numbers (|reading − reference| ≤ tolerance, inclusive; also a database
  check); otherwise pass/fail is entered. A pass sets the next date (given,
  else date + interval). A **failure** takes the equipment out of service
  and opens a non-conformance (source equipment; HIGH when it serves a
  checkpoint, MEDIUM otherwise) stating that measurements since the last
  passing calibration are in doubt; a later passing calibration returns it
  to service. It cannot be put back in service by hand while its latest
  calibration failed.
- **Maintenance** (preventive, repair, deep cleaning, inspection) is
  recorded the same way, with its own next date. Staff who record food
  safety record calibrations and maintenance and may take equipment out of
  service; managers register, return to service and retire.
- **Due dates** are flagged 30 days ahead (as documents) and when passed;
  equipment with an interval but no record is due at once. Overdue, due
  soon and out-of-service equipment appear under Needs attention.
- **Not yet:** blocking temperature readings from out-of-service
  thermometers, spare parts and costs, maintenance contracts.

### ADR-100 Compliance score, mock recalls and the batch report — Accepted (C2e built)

- **Compliance score per branch** from recorded facts only, over the last
  7, 30 or 90 days ending today in the branch's time zone. Four parts, each
  passed / counted:
  - records in spec (food safety records);
  - checklist items OK (answers);
  - corrective actions on time (actions due in the period, done by their
    due date);
  - equipment calibrated, as of now (equipment with a planned calibration,
    or out of service, that is in service, passed its last calibration and
    is not overdue; never calibrated counts as not calibrated).
    A part with nothing counted has **no score** rather than 100 %. The
    overall score is the plain mean of the parts that have one — equal
    weights, no hidden factors — rounded half up to a whole percent, and is
    empty when no part has data. Open high and critical non-conformances are
    shown beside it but not scored. The bands (90+ good, 75–89 fair, below 75
    poor) are a display convention of this product, not a standard. Branch
    scope follows `foodsafety.view`.
- **Mock recall** (`MRC-` number; `recalls.manage` to run,
  `traceability.view` to see): a timed drill on one lot that **never
  touches stock**. Starting it records the site running it, the scenario,
  an optional target time set by the user (no default is assumed), and
  copies the lot's book position — brought in, left the business, stock by
  warehouse, location and status, number of trace gaps (ADR-033) and of
  suppliers on record — and starts the clock. The team enters what it
  physically found at every place; completing it stops the clock (elapsed
  seconds stored) and scores it. Problems: target missed (inclusive),
  stock found differs from the book, not fully accounted for
  ((left + found) / brought in ≠ 100 %), trace gaps, origin unknown (no
  supplier receipt and no posted production order). Any problem opens a
  MEDIUM non-conformance (source `MOCK_RECALL`) at the branch that ran it,
  stating the problems, time against target and quantities. A running
  drill can be cancelled with a reason. Completed and cancelled drills are
  frozen by database triggers, as is the book position.
- **Batch report**: one click on a lot's trace page gives a PDF (ADR-089
  layout): the lot and product, expiry, brought in / left / on hand,
  recall hold, every recorded movement (first 500, stated when cut),
  suppliers with receipt, order and delivery-note references, what it was
  made from and went into, shipments, recalls and the gaps — from recorded
  movements only.
- **Not yet:** drills across several lots or a whole supplier, notifying
  customers in a drill, trend of the score over time, weights chosen by
  the organization, POS sales linked to lots in the report.

### ADR-101 Location zones, receiving inspection and directed put-away — Accepted (C3a built)

- **Zones**: every storage location has a use — receiving, quarantine,
  storage, picking or dispatch (existing locations: storage) — next to its
  temperature zone.
- **Receiving area**: a receipt posted without a location lands on the
  warehouse's receiving location when it has exactly one; otherwise as
  before.
- **Receiving inspection**: products can be marked "inspect on receipt";
  their accepted receipt quantities go to QUARANTINE whatever the form
  says (lines flagged on the form do too). Each quarantined receipt line
  gets one inspection: packaging, labelling and condition (yes/no), an
  optional temperature, the accepted quantity (base unit) and a reason for
  any rejected part. Accepting goods that failed a check needs a note. The
  accepted part moves QUARANTINE → AVAILABLE and the rest → REJECTED in
  one status-change document (reason INSPECTION); releasing needs the lot
  to be usable. Inspections are evidence (insert-only, a trigger refuses
  changes); a receipt with an inspection can no longer be reversed. Needs
  `inventory.quarantine.release` at the warehouse. Waiting lines appear
  under Needs attention.
- **Put-away rules** per warehouse: priority (1 first), match on product,
  category and/or storage temperature (none = any product), target
  location. Targets must be active storage or picking locations; a rule's
  temperature must match its location. When suggesting, the first matching
  rule whose location still fits the product's storage requirement wins;
  unfit rules are skipped. Without one, a fitting location already holding
  the product is suggested; otherwise none. Managed with
  `warehouses.manage`.
- **Put-away worklist**: available stock in receiving locations (or
  without a location, in a warehouse that has storage locations). A
  put-away is a transfer between locations in the ledger (`inventory.transfer`)
  and is refused into a location that is not storage/picking or whose
  temperature differs from the product's storage requirement.
- **Not yet:** moving quarantined stock to a quarantine location
  automatically, capacity limits per location, inspection checklists set
  by the organization, an NC raised on rejection, scanning (C3d).

### ADR-102 Pick lists, waves and delivery from picked stock — Accepted (C3b built)

- **Pick list** (`PCK-`) for one confirmed sales order: for each open line,
  which lot to take from which place. Stock is planned first-expiring first
  (expiry, best-before, oldest receipt), then picking before storage before
  receiving areas, then by location code. Quarantine and dispatch areas,
  expired and recall-held lots are never planned. Quantities held by other
  planned lists in the same warehouse are not offered again (planning is
  serialized per warehouse). What cannot be planned is reported as a
  shortage; nothing at all refuses the list. One open list per order.
- **Staging**: each line goes to the warehouse's active dispatch location
  at the product's storage temperature (the first by code); without one
  the list is refused — chilled goods are never staged ambient.
- **Picking**: the picker records what was picked per line (never more
  than planned; less needs a reason). Confirming moves the picked stock to
  the dispatch locations in one TRANSFER document. Lines are then fixed
  (trigger).
- **Delivery**: a picked list delivers exactly its staged lots and places
  in the existing CUSTOMER_DELIVERY flow (ADR-047) with cost of goods per
  line; the order line gets the picked quantity. While an order has an
  open list, a plain delivery or cancelling the order is refused.
- **Cancelling**: a planned list releases its hold; a picked list moves the
  stock back where it was taken from, in a TRANSFER document.
- **Dispatch areas are reserved**: automatic FEFO consumption (POS sales,
  production, plain deliveries) no longer takes stock from dispatch
  locations.
- **Wave** (`WAV-`): several confirmed orders of one warehouse planned
  together (all or nothing), with one pick sheet summing the planned lists
  by place, product and lot in walk order (by location code). Pick sheets
  for lists and waves print as PDFs.
- Planning, picking and cancelling need `inventory.transfer` at the
  warehouse; delivering needs `b2b.manage`.
- **Not yet:** pick lists for branch shipments (they are still built by
  hand), packing and loading confirmation (C3c), scanning (C3d),
  reservations honoured by POS and production before picking, splitting a
  wave between pickers.

### ADR-103 Packing, loads and dispatch — Accepted (C3c built)

- **Packing**: a picked list's stock is packed into numbered units
  (`PKU-`; carton, crate, pallet, bag, other) with their exact contents
  (pick list line and base quantity, never more than picked) and an
  optional gross weight. Packing with no quantities puts everything still
  unpacked into the unit. Units can be unpacked until the list is on a
  load; cancelling a picked list unpacks it. A packing list per order
  prints as a PDF. Packing moves no stock: the goods are already in the
  dispatch location (ADR-102).
- **Load** (`LOD-`): one vehicle trip from a warehouse — vehicle, driver,
  note. Only picked lists of that warehouse whose picked stock is fully
  packed can be put on it; a list can be taken off again while the load
  is open. On a load, a list is delivered or cancelled only through the
  load.
- **Loading confirmation**: each unit is confirmed on the vehicle by its
  id (click) or its number (typed or scanned, case-insensitive); a unit not
  on this load or already loaded is refused.
- **Dispatch** (`b2b.manage` and `inventory.transfer`): only when every
  unit is loaded. The vehicle temperature is required when any product on
  the load is chilled or frozen; it is recorded, not judged, as no vehicle
  limit has been set by the organization. Seal number and note are
  optional. Every list on the load is delivered (ADR-102) in the same
  transaction. A load manifest prints as a PDF.
- **Cancelling** an open load takes its lists off (they stay picked and
  packed) and clears the loading confirmations.
- Dispatched and cancelled loads, and the units of delivered lists, are
  frozen (triggers).
- **Not yet:** printed unit labels with barcodes (C3d), vehicle
  temperature limits and in-transit temperature logging, routes and
  proof of delivery (C7), loads for branch shipments.

### ADR-104 Handheld scanning and labels — Accepted (C3d built; D5 decided: both)

- **D5 decided: both** keyboard-style handheld scanners (Zebra, Honeywell
  and similar, which type the code and press Enter) and phones (the
  camera). No special hardware integration is needed for the first: any
  scanner set to keyboard mode with an Enter suffix works with the scan
  fields. Camera scanning uses the browser's own barcode reader
  (BarcodeDetector: Chrome and Edge on Android, among others); where the
  browser has none, the camera button is not shown and the field is used.
  The site now allows the camera for itself only
  (`Permissions-Policy: camera=(self)`); microphone stays blocked.
- **Validation status:** tested in the browser with simulated keyboard
  input only. Not yet tested on a physical Zebra/Honeywell device or a
  phone camera — to be checked at the pilot. The store apps' web views
  (ADR-061) may need their own camera permission.
- **Scan text** is cleaned before use: control characters (Enter, Tab,
  GS1 group separators) are dropped and spaces trimmed.
- **Labels**: Code 128 (code set B), drawn as SVG from our own encoder
  (no new library), for pack units (unit number, order, customer, n of m)
  and for storage locations (code, name, use, temperature). Printed from
  the browser. The numbers are ours, not GS1 identifiers (no SSCC/GTIN is
  issued).
- **Scan lookup**: one field recognises a pack unit, pick list, load,
  location (by code), product (by barcode or SKU) or lot, within what the
  user may see.
- **Screens** (Inventory → Scanner), sized for phones:
  - _Guided picking_: line by line in walk order — scan the location (must
    match), scan the product (barcode, SKU or lot; must match), confirm the
    quantity (short needs a reason); the result is submitted as one pick
    (ADR-102), which the server checks again.
  - _Loading_: scan each unit onto the vehicle (ADR-103).
  - _Counting_: scan a product barcode, SKU or lot to find its count
    lines, then enter what is counted.
    The field empties and refocuses after every scan, ready for the next.
- **Not yet:** QR codes and GS1-128 data on our labels, label printers
  (ZPL), scanning at receiving and put-away, offline scanning.

### ADR-105 Sales analytics and targets — Accepted (C4a built)

- **Source**: paid POS orders only, net of VAT; refunds are deducted on
  their order's business date (as the dashboard, ADR-078). Imported sales
  files (ADR-036) and B2B invoices are not part of this report yet.
- **Currency**: each branch sells in its company's currency (ADR-086);
  figures are converted into the group's currency, or the chosen
  company's, at the period's average rate. A currency without a rate is
  left out and named on the page — never converted at a guessed rate.
- **Figures**: net sales, orders, average ticket (net ÷ orders); by branch
  (with share), channel, ISO weekday, hour of ordering in the branch's
  time zone, and day.
- **Comparisons**: the period of the same length just before, and the same
  calendar dates one year earlier (29 February → 28 February). Growth is
  (current − base) ÷ base and is shown only when the base is above zero.
- **Targets** (`sales.targets.manage`, new; granted to administrators,
  operations managers and finance): net sales per branch per calendar
  month, set by the organization in the branch's company currency (none
  assumed). For any period, a month's target is shared out evenly over its
  days (amount × days of the period in the month ÷ days in the month).
  Achievement = net ÷ target, shown only when a target exists. Targets are
  listed for every visible branch, with or without a warehouse.
- **Export**: CSV or Excel of branches and days.
- **Not yet:** targets by channel or weekday, weighting targets by weekday
  patterns, forecasts (I1), imported sales and B2B in the same view.

### ADR-106 Stock ageing, turnover and days on hand — Accepted (C4b built)

- **Source**: the stock ledger (quantities and values) and the moving
  average valuation (ADR-021) only; nothing is stored.
- **Ageing** is of stock on hand today, at moving average cost. A lot's age
  is counted from its first receipt (wherever it is now); stock without
  lots is aged first in first out from its recorded arrivals in that
  warehouse (opening balances, receipts, transfers in, production output,
  customer returns, positive adjustments) — what is on hand is taken to be
  the most recent arrivals. On-hand quantity not covered by recorded
  arrivals is shown as "age unknown". Buckets 0–30, 31–60, 61–90, 91–180
  and over 180 days are a display convention of this product. Expired lots
  still on hand are valued separately.
- **Usage** over a period: consumption (recipe use, production, POS) and
  customer deliveries, net of their reversals. Write-offs are reported on
  their own and are not usage. Transfers between warehouses are not usage.
- **Turnover** = usage value ÷ ((opening value + closing value) ÷ 2);
  **days on hand** = closing value ÷ (usage value ÷ days in the period).
  Opening and closing values come from the ledger at the start and end of
  the period (each branch's calendar). Neither is shown without stock or
  without usage.
- **Slow movers**: products with stock on hand and no usage in the period.
  Products whose cost is incomplete (ADR-021) are marked.
- Values are converted into the report currency at the period's average
  rate; currencies without a rate are left out and named. Needs
  `inventory.valuation.view`. CSV and Excel.
- **Not yet:** ageing at a past date, quantity-based turnover, service
  level and stock-out days, ABC classification.

### ADR-107 Menu engineering — Accepted (C4c built)

- **Method**: Kasavana–Smith. Among the items analysed, an item is
  _popular_ when its share of items sold is at least 70 % of an equal
  share (1 ÷ number of items), and _profitable_ when its contribution
  margin per item (average net price − cost per item) is at least the
  sales-weighted average margin. Stars: both; plowhorses: popular only;
  puzzles: profitable only; dogs: neither. The short advice per class is a
  display convention.
- **Sales**: POS lines of paid orders in the period, net of VAT and
  discounts, less refunded quantities (revenue reduced in proportion).
- **Cost**: the standard cost of the item today, not at the time of sale —
  the active recipe version's cost per portion at moving average cost in
  the selling warehouse (ADR-031), or the product's average cost there ×
  quantity per item. Price and cost are taken in the selling warehouse's
  currency and both converted into the report currency at the period's
  average rate. Option price changes are in the price; options' extra
  ingredients are not in the cost.
- **Not classified**: combos, items whose recipe has no active version,
  product items without a cost. They are listed with their sales and the
  reason. Recipes with uncosted ingredients are classified and marked.
- A category filter analyses one menu category at a time (the classes are
  relative to the items analysed). Needs `sales.view` and
  `recipes.costs.view`. CSV and Excel.
- **Not yet:** cost at the time of sale, combos split into components,
  option ingredients, per-branch menus compared side by side.

### ADR-108 Kitchen display performance — Accepted (C4d built)

- **Source**: kitchen tickets (ADR-063) only. A ticket's time runs from
  when it reached its station to when it was bumped; recalled-and-rebumped
  tickets count their last bump. Tickets count on the day and hour they
  were sent, in the branch's time zone.
- **Figures** per station, hour sent and day: tickets sent, median, 90th
  percentile (linear interpolation, as SQL percentile_cont) and average
  time of bumped tickets; share within target; tickets not bumped; items
  and items voided after reaching the kitchen. Right now: tickets on the
  screens and those already past their target.
- **Within target** means under the station's target minutes, the same
  rule as the station screen (reaching the target is late). Targets are
  the stations' current settings — a changed target re-judges past
  tickets; no history of targets is kept yet.
- No figure is shown without bumped tickets. At most 50 000 tickets are
  read per request (the page says so when the period holds more). Needs
  `sales.view` at the branches shown. CSV and Excel.
- **Not yet:** per-item preparation times, staff on shift against
  tickets, target history.

### ADR-109 Cost centres, expense categories and operating expenses — Accepted (C5a built)

- **Categories** are the organization's own (none are created for it); each
  has a code, names and a P&L group: occupancy, utilities, staff,
  marketing, repairs and maintenance, administration, delivery, other.
  **Cost centres** belong to one branch or are shared (head office).
  Both can be archived; archived ones take no new expenses.
- **An expense** belongs to a branch and is in that branch's company's
  currency (ADR-086): date (not in the future), category, optional cost
  centre (of that branch, or shared) and supplier, description, the
  supplier's document number, net and VAT as on the document, gross =
  net + VAT (check). Receipts and invoices are attached (ADR-051, entity
  EXPENSE). Numbered `EXP-`.
- **Never edited**: a trigger refuses any change except the one reversal,
  which needs a reason; reversed expenses stay on record and leave the
  totals.
- **Permissions** (new): `expenses.view` and `expenses.manage`, both
  branch-scopable. Administrators and finance have both, branch managers
  both at their branch, operations managers and analysts view. Categories
  and cost centres need `expenses.manage` organization-wide.
- Lists filter by period, branch and category, with posted totals per
  currency and P&L group; CSV and Excel.
- **Not yet:** VAT on expenses in the VAT summary and accounting export
  (the VAT is recorded, not yet reclaimed through the system), expenses
  in foreign currencies, approval of large expenses, recurring expenses,
  spreading one bill over several months, expenses from supplier invoice
  charge lines.

### ADR-110 Branch budgets and budget against actual — Accepted (C5b built)

- **A budget** is set per branch, calendar month and line, in the branch's
  company currency (ADR-086), net of VAT; nothing is assumed and an empty
  month has no budget. Lines: cost of sales and the expense P&L groups
  (ADR-109). The **sales line is the branch's sales target** (ADR-105) —
  one figure, set on the targets page, not entered twice.
- **Derived rows**: gross profit = sales − cost of sales; total expenses =
  the sum of the groups; operating result = gross profit − total
  expenses. A derived row exists only when one of its parts does.
- **Actuals** (one definition, `branchActualsInTx`, to be reused by the
  branch P&L):
  - sales — paid POS orders net of VAT less refunds (business date),
    active lines of posted sales imports (sale date) and posted B2B sales
    invoices' net in the company currency (invoice date), each to the
    branch of its warehouse;
  - cost of sales — the stock value POS orders used, the stock value of
    an import shared over its months by net amount (by line count when it
    has none), and the cost of goods of B2B invoices;
  - expenses — posted operating expenses' net by P&L group (expense date).
- **Variance** = actual − budget, with its share of the budget; above
  budget is favourable for sales, gross profit and the operating result,
  below budget for cost rows. A line with no budget has no variance.
- **Year to date** runs from January to the current month in the
  branch's time zone (the current month is still open and compared with
  its full budget); past years in full, future years have no actuals.
- **Permissions** (new): `budgets.view` (branch-scopable) and
  `budgets.manage`. Administrators and finance have both; operations
  managers, branch managers (at their branch) and analysts view.
- **Not yet:** budget versions and approval, copying last year or
  spreading a yearly figure over months, prorating the open month,
  budgets per cost centre, foreign-currency budgets.

### ADR-111 Branch profit and loss — Accepted (C5c built)

- **Source**: the shared branch actuals of ADR-110, so the P&L, budget
  against actual and (later) consolidation agree. Two additions to them:
  - **stock losses** — write-offs, adjustments and count differences net
    of their reversals, as in the waste report (ADR-041), on the day in
    the branch's time zone; stock found reduces them. They come after
    gross profit and before operating expenses, and have no budget line
    (budget against actual shows them as actual only);
  - **net sales by source** — the till, sales imports and B2B invoices.
    Imported sales and their stock cost now count on the day sold (cost
    shared by net amount, by line count without one), so any period is
    exact, not only whole months.
- **Rows**: net sales (by source), cost of sales, gross profit, stock
  losses, each expense group, total expenses, operating result
  = gross profit − stock losses − expenses. Every row shows its share of
  net sales; nothing without sales. The operating result is before
  depreciation, interest and tax unless those are recorded as expenses —
  the system has no fixed assets or loans.
- **Columns**: one per branch in its company's currency, and a total per
  company with two or more branches shown. Branches in different
  currencies are never added (consolidation into one currency is C5d).
  With one branch chosen: its months (when the period spans several),
  the period total and the same period last year.
- **Permission** (new): `pnl.view`, branch-scopable — administrators,
  finance, operations managers, analysts, and branch managers at their
  branch. Periods up to three calendar years. CSV and Excel.
- **Not yet:** consolidation across companies and currencies (C5d),
  allocating head-office costs to branches, depreciation, staff costs
  from payroll, a P&L by brand or cost centre, PDF.

### ADR-112 Consolidated group P&L — Accepted (C5d built)

- **Each company's P&L** is the sum of its branches' figures from the
  shared branch actuals (ADR-110, ADR-111), in the company's currency.
- **Conversion** into the group currency (the organization's, ADR-086) at
  the average of the period's rates for that currency, or the latest
  earlier rate when the period has none — the rule every group report
  uses. Each figure is converted, then the derived rows are recomputed. A
  company whose currency has no usable rate is **left out of the group
  total and named** on the report; no rate is assumed.
- **Intercompany**: a customer can be marked as one of the group's own
  companies (`customers.group_company_id`, set on the customer page with
  `b2b.manage`). On consolidation, net sales invoiced to such customers
  come off B2B and total net sales and, by the same amount, off cost of
  sales — the buying company's cost of that stock. This is right when
  the buyer has used or sold the stock in the period (usual for food);
  **profit still held in the buyer's unsold stock is not eliminated**,
  and the report says so. Transfers of stock between companies do not
  exist (ADR-086), so there is nothing else to eliminate.
- **Report**: one column per company (converted), eliminations, group
  total with shares of sales; a table of each company in its own
  currency with its intercompany sales. CSV and Excel.
- **Permission** (new): `pnl.consolidated.view`, organization-wide only —
  administrators, finance, operations managers and analysts.
- **Not yet:** eliminating unrealized profit in stock, intercompany
  purchases matched against the seller's invoices, minority interests,
  closing-rate translation and translation differences, a consolidated
  balance sheet (there is no general ledger), consolidation by brand.

### ADR-113 Import shipments — Accepted (C6a built)

C6 (trade) is built in parts: **C6a** import shipments, HS codes and
origin; C6b trade documents and certificates with expiry and
requirements per country; C6c customs entries (duty, freight, insurance)
feeding landed cost over the shipment's receipts.

- **Products** carry an optional **HS code** (the tariff code the user's
  customs broker uses: 6–12 digits, typed with dots or spaces, stored as
  digits) and **country of origin** (ISO 3166-1 alpha-2). No tariff
  schedule or duty rate is shipped or assumed. The country list comes
  from the runtime's CLDR data, not a list kept in the code.
- **An import shipment** (`IMP-`) is goods from one supplier travelling to
  one warehouse, and belongs to that warehouse's company: transport mode,
  Incoterm (2020), origin, ports, carrier, bill of lading / air waybill,
  vessel or flight, expected departure and arrival.
- **Orders**: approved purchase orders from the same supplier to the same
  warehouse, not fully received; one order may travel on several
  shipments (split deliveries).
- **Containers**: ISO 6346 numbers with the **check digit verified**,
  type, seal, and a set point for reefers only (−60 to 40 °C).
- **Steps**: planned → in transit (needs at least one order) → arrived →
  cleared → closed, each dated (not in the future, not before the
  previous step; the database checks the order of dates). Cancelling
  needs a reason and is possible before arrival only. Details, orders
  and containers change until cleared.
- **Receipts**: after arrival, posted receipts of the shipment's orders
  are linked to it (one shipment per receipt) — the set C6c spreads
  duty and freight over. An order with linked receipts stays on the
  shipment.
- **Late**: past its expected arrival and not yet arrived — shown on the
  list and in Needs attention.
- Files (B/L scans, invoices) attach to the shipment (ADR-051).
- **Permissions** (new): `trade.view` and `trade.manage`, scopable to
  the destination warehouse or branch. Administrators and procurement
  both; operations managers, warehouse, finance and analysts view.
- **Not yet:** documents and certificates with expiry (C6b), customs
  entries and landed cost from the shipment (C6c), carrier tracking
  feeds, demurrage and detention, packing lists per container,
  shipment-level quantities different from the orders.

### ADR-114 Trade documents and requirements — Accepted (C6b built)

- **Document types are the organization's own** (code, names, held for
  each shipment or each product, with or without an expiry date). None
  are created for it and no authority's rules are shipped: what SFDA,
  customs or a halal body asks for is entered by the user.
- **Requirements** say when a type is needed: into a country (the
  importing company's country, ADR-083), from an origin, for products
  whose HS code starts with a prefix (2–12 digits); an empty condition
  matches everything. They are never edited — a change is a new one and
  the old one archived.
- **Matching** (pure, `document-rules.ts`): a product's origin is its
  own, else the shipment's. Unknown facts never match a condition, and
  the checklist names the products without an HS code or origin and says
  when the company has no country, rather than guessing. A shipment-wide
  requirement with no product condition applies to every shipment that
  matches its countries.
- **Documents** are held for one shipment or one product (product
  registrations and permits serve every shipment of that product):
  number, issuer, issue and expiry dates (required when the type has an
  expiry; not before issue), note, scan (ADR-051). Renewal edits the
  number and dates (audited); removal archives with a reason.
- **Checklist** on each shipment: one line per shipment document needed,
  one per product for product documents, with the best document held
  (latest expiry) and its state — held, expiring within 30 days (the
  window of ADR-079/091), expired or missing. **Marking a shipment
  cleared is refused** while any line is missing or expired
  (`SHIPMENT_DOCUMENTS_MISSING`, naming them).
- **Needs attention**: trade documents expired or expiring within 30
  days — product documents, and those of shipments not yet closed.
- **Permissions**: `trade.view` / `trade.manage` (ADR-113). Shipment
  documents follow the shipment's warehouse scope; types, requirements
  and product documents need `trade.manage` for the whole organization.
- **Not yet:** export documents and requirements of destination
  countries for sales, per-container documents, reminders by e-mail
  ahead of expiry, document templates or generation, links to
  authorities' systems (e.g. SFDA, FASAH).

### ADR-115 Customs entries and shipment charges — Accepted (C6c built)

- **Customs entry**: a declaration on an arrived shipment as customs
  assessed it — declaration number (UQ per shipment), date (not in the
  future), broker, customs value, **duty assessed** and **import VAT**,
  all in the shipment company's currency (ADR-086). No duty rate or
  tariff is assumed: the figures come from the declaration. Import VAT
  is recorded, not added to stock (it is not a cost of the goods;
  reclaiming it through the VAT return is not built yet).
- **Shipment charge**: freight, duty, insurance, handling or other,
  entered in any document currency (converted at the rate on the posting
  date, ADR-053), optionally against a customs entry (for duty), on an
  arrived, cleared or closed shipment with at least one linked receipt.
  It is **spread over every line of all the shipment's posted receipts**
  (ADR-113) — by value in the company's currency (each receipt's prices
  × its own rate, so receipts in different currencies weigh fairly) or
  by quantity when all lines share a base unit — with the largest
  remainder rounding of ADR-028, then **posted per receipt as landed
  costs** through the inventory module: only the share for stock still
  on hand is added to its value, the rest is recorded as relating to
  stock already used. One charge makes one `LCA-` document per receipt,
  linked to it. The orders are locked in id order, as for receipts.
- Needs `inventory.valuation.revalue` at the warehouse (as any landed
  cost); recording customs entries needs `trade.manage`.
- **Append-only**: customs entries and charges are never changed or
  removed (trigger; no UPDATE/DELETE grant). A mistake is corrected by a
  revaluation (ADR-028).
- **Shipment costs**: goods received (company currency), charges by
  type, landed total and charges as a share of the goods; each
  declaration with its duty assessed against the duty posted (flagged
  when they differ).
- **Not yet:** allocation by weight or volume (needs product weights),
  duty per HS line of the declaration, linking a charge to the
  forwarder's or broker's supplier invoice for payment, import VAT in
  the VAT return, demurrage and detention, estimated charges before the
  invoices arrive.

### ADR-116 Own fleet: trips, proof of delivery and cold chain — Accepted (C7a built)

C7 (logistics and CRM) is built in parts: **C7a** own fleet for
distribution from warehouses; C7b riders for restaurant delivery orders;
C7c customer segments and feedback; C7d campaigns (needs a messaging
provider — Q to be asked before it is built).

- **Vehicles**: code, plate, type, home warehouse, capacity;
  refrigerated vehicles must have a temperature range (database check);
  archived ones take no new trips.
- **Driver role** (new system role, also added to existing
  organizations): `logistics.view` and `logistics.deliver`, usually at
  warehouse scope. A trip's driver must be a member whose role grants
  `logistics.deliver` covering the trip's warehouse.
- **Trips** (`TRP-`): one vehicle (based at the warehouse) and one
  driver for a day, with ordered **stops**: posted B2B customer
  deliveries (ADR-046) from that warehouse, and transfers in transit
  from it (ADR-026). A consignment is on one open stop at a time
  (unique index; a failed stop frees it for another trip). Planned →
  on the road (needs stops; optional odometer) → completed (every stop
  delivered or failed; odometer not below the start) — or cancelled
  before it starts, with a reason, freeing its stops.
- **Proof of delivery**: recipient name, time, temperature at handover
  (required on refrigerated vehicles, and also kept as a reading), a
  **signature drawn on the phone** stored as SVG path data restricted to
  move/line commands and numbers (so nothing but a line can be stored or
  drawn back), photos as attachments (ADR-051), note. Final once
  recorded (database trigger). Not delivered: the reason is kept.
- **Cold chain**: readings on the road (−60 to 60 °C) flagged as an
  **excursion** when outside the vehicle's range; trips with excursions
  in the last 7 days are in Needs attention. Readings are append-only.
- Recording on the road needs `logistics.deliver` and being the trip's
  driver — or also holding `logistics.manage` there (planners stand in).
  Planning needs `logistics.manage`.
- **What it does not change**: stock. Deliveries were posted when
  dispatched and transfers are still received at the destination as
  before (ADR-026); a failed delivery's return is not posted
  automatically.
- **Not yet:** riders and dispatch for POS delivery orders (C7b), route
  optimisation and maps, live GPS, temperature loggers feeding readings,
  logistics cost per trip and per drop, returns from failed deliveries,
  customer notifications.

### ADR-117 Own riders for delivery orders — Accepted (C7b built)

- **What is delivered**: paid POS orders on the delivery channel sold at
  a branch. Platform orders (ADR-066) are delivered by the platform and
  refused here; takeaway and dine-in orders too.
- **A home delivery** (one per order) holds the customer's name, phone,
  address and directions **for this delivery only**. A dispatcher
  (`pos.dispatch` at the branch — new; administrators, operations and
  branch managers, cashiers) creates it from the dispatch board.
- **Riders** are members whose role grants `logistics.deliver` covering
  the branch — the Driver role (ADR-116) at branch scope, or branch
  managers, who now also hold it, standing in. Waiting → assigned (and
  reassigned until it leaves) → on the way (picked up by the assigned
  rider) → delivered (optionally who took it) or not delivered (reason).
  Cancelled with a reason before it leaves. A voided order cannot be
  picked up; the dispatcher cancels its delivery.
- **The rider's phone page** lists their deliveries with the address, a
  call link and a map **search link** (no map service is called by the
  system and no location is collected), and the steps.
- **Dispatch board** per branch and day: delivery orders still without a
  delivery, deliveries in progress with minutes since the order, the
  branch's riders with what each carries, and per rider delivered, not
  delivered and the median minutes on the road and from order to door.
- **Privacy**: the address, phone, name and directions are **erased 30
  days after the delivery ends** by a daily job (ADR-087); the audit log
  never contains them. The delivery record, times and outcome remain.
- **Not yet:** cash collected on delivery and its reconciliation per
  rider, delivery fees and zones, promised times and lateness alerts,
  customer tracking links and notifications, address book for repeat
  customers, rider shifts and pay, live location.

### ADR-118 Customer segments and guest feedback — Accepted (C7c built)

- **Segments** are saved conditions, not stored lists: worked out from
  paid POS orders (gross less refunds) each time they are looked at.
  Conditions (all optional, all must hold): look-back window (1–1 095
  days, default 365) for orders and spend; visited within / not visited
  for N days (last visit ever, business date); at least / at most orders;
  at least spend; visited any of chosen branches; agreed to receive offers
  (ADR-068 consent); at least points. Names are unique ignoring case.
  Erased customers are never included.
- **RFM**: guests who bought in the window are scored 1–5 by quintile on
  recency, frequency and spend against each other, then grouped —
  champions (R ≥ 4, F ≥ 4), loyal (F ≥ 4), new (R ≥ 4, one order), at
  risk (R ≤ 2, F ≥ 3), lost (R = 1, F ≤ 2), others. The usual reading,
  shown as a guide, not used to decide anything.
- **Export** of a segment's members (CSV/Excel) needs `customers.manage`;
  phone and e-mail are included **only for guests who agreed to receive
  offers**; each export is audited by count only, never by person.
- **Guest feedback**: every paid order's receipt carries a QR and a link
  signed with the integration key (HMAC-SHA256 of the order id, so it
  cannot be guessed or forged). The public page asks for a 1–5 rating and
  an optional comment — nothing about the guest — once per order
  (unique), within 14 days of the order. The rating and comment never
  change (database trigger).
- **Follow-up**: ratings of 2 or less appear in Needs attention for those
  with `customers.manage` until marked reviewed (with what was done) or
  **turned into a customer complaint** (ADR-098) at the order's branch,
  which also needs `foodsafety.record` there; the complaint is linked.
- **Feedback page**: count, average, share of 4–5 stars and low ratings
  for a period, by branch, with each comment.
- Permissions: the existing `customers.view` / `customers.manage`
  (organization-wide).
- **Not yet:** campaigns to a segment (C7d, needs a messaging provider),
  segments by items bought or channel, NPS, replying to the guest,
  feedback for platform orders (no receipt from us), rating questions
  per aspect (food, service, delivery).

### ADR-119 Campaigns, provider-neutral — Accepted (C7d built; sending waits for a provider)

Decision (2026-11-05): build campaigns without choosing a messaging
provider; no provider adapter is shipped until one is tested with the
customer's own account and credentials.

- **A campaign** is a message on one channel (SMS, WhatsApp or e-mail —
  e-mail needs a subject) to a saved segment (ADR-118). The message may
  use `{name}` (the guest's first name) and nothing else. Optional: leave
  out guests messaged by another campaign within N days; count visits
  within N days (default 7) as results. Drafts change freely.
- **Audience**: the segment's guests who **agreed to receive offers**
  (ADR-068), are not erased and have a contact for the channel (phone for
  SMS and WhatsApp, e-mail for e-mail), less those messaged recently. The
  draft shows each step's count, the message as a guest would read it
  (unsubscribe link included) and, for SMS, its parts by the GSM-7
  (160 / 153) and UCS-2 (70 / 67) rules.
- **Launch** (new permission `campaigns.send`: administrators, operations
  managers) fixes the recipients and schedules sending, now or at a time
  in the organization's zone. It is **refused while no provider is
  connected for the channel** — at present always, as no adapter exists.
  Recipients hold **no phone or e-mail**: the contact is read at the
  moment of sending, and a guest who withdrew consent or was erased in
  between is skipped.
- **Sending** is a job every minute (ADR-087): due campaigns, a batch of
  recipients at a time, through `MessagingProvider.send`; failures are
  kept per recipient with the provider's message. Cancelled before it
  goes, pending recipients are left out.
- **Unsubscribe**: every message ends with a link signed with the
  integration key (HMAC-SHA256 of the recipient); the public page lets
  the guest stop all offers from the organization — consent withdrawn,
  marked on the recipient and audited without a person's details.
- **Results**: recipients sent, failed, left out, waiting, stopped
  offers; guests who came back within the window, their orders and spend.
- **A provider adapter, when added**, comes with its connector kind and
  sealed credentials (ADR-048), delivery receipts and the provider's own
  opt-out keywords, and is only enabled after a real test.
- **Not yet:** any provider adapter, WhatsApp template approval flow,
  e-mail HTML and sender domain set-up, quiet hours and frequency caps
  across all campaigns, A/B variants, coupon codes per recipient.

### ADR-120 Transparent demand forecasts and forecast-based orders — Accepted (I1a built)

Decision (2026-11-05): forecast demand per product × warehouse from the
ledger with methods a buyer can check by hand, and offer a forecast-based
order next to the par-level suggestion (ADR-025). Nothing is predicted by
a model that cannot be explained, and no input is guessed.

- **Demand** is what left the warehouse to be used: consumption (sales
  and production), customer deliveries and transfers to another
  warehouse, net of their reversals, by business day in the warehouse's
  time zone. Write-offs, returns, count differences and moves between
  locations of one warehouse are not demand. History is the last 56
  days; an item with under 28 days since its first movement at the
  warehouse gets no forecast.
- **Methods**: average of the last 28 days, average of the last 7 days,
  and the same weekday over the last 4 weeks. Each is scored over the
  last 14 days by one-day-ahead forecasts from the days before: WAPE
  (absolute error over actual demand), bias and RMSE. The item uses the
  method with the lowest WAPE (ties: the steadier, in that order; no
  demand in those days: the lowest RMSE). The page shows every item's
  weekly demand, method, error, bias and the next 7 and 28 days; CSV and
  Excel export.
- **Forecast order**: forecast demand over the lead time plus a review
  period, plus safety stock z × RMSE × √(those days), less usable stock
  and open orders, rounded up to whole purchase units and the supplier's
  minimum. z is the standard normal quantile of the organization's
  service level: 90, 95 (default), 98 or 99 %. The review period is the
  organization's (1–90 days, default 7). The lead time is the supplier's
  for the product, else the supplier's own; **without one no forecast
  order is offered** ("No lead time set").
- **Ordering**: the reorder plan shows both suggestions; the buyer picks
  min–max or forecast quantities when creating drafts. Quantities are
  worked out again on the server; lines without a supplier, a known price
  or a forecast quantity are skipped and named.
- **Not stored**: forecasts are worked out when asked, so they always
  match the ledger; only the two settings are kept
  (`procurement_settings.forecast_review_days`, `forecast_service_level`).
- **Known limit**: imported sales post their stock use when imported, so
  a day imported late counts on the day it was imported.
- **Not yet**: production forecasts (built in I1b, ADR-121), seasonality beyond the week, holidays and
  promotions, forecasts for items without a reorder level on the plan,
  storing forecasts to track their accuracy over time.

### ADR-121 Forecast batches for the central kitchen — Accepted (I1b built)

Decision (2026-11-05): the production plan (ADR-045) shows forecast
batches beside the batches it plans from branch requisitions and par
levels, with the methods, scoring and short-history rule of ADR-120.

- **Two bases**, chosen on the plan:
  - **What leaves this kitchen** (default): demand as in ADR-120 at the
    kitchen's warehouse — its own use, customer deliveries and transfers
    to the branches — against usable stock at the kitchen.
  - **What all branches use**: use and customer deliveries of the
    preparation in every warehouse of the organization (transfers between
    warehouses are not use), by business day in the kitchen's time zone,
    against the stock held anywhere, usable or in transit. Totals only;
    no branch's figures are shown. Meant for preparations only this
    kitchen makes: with two kitchens making the same one, plan from what
    leaves each kitchen.
- **Batches**: forecast demand over the next N days from today (1–14,
  default 2, chosen on the plan, not stored) plus safety stock z × RMSE ×
  √N at the organization's service level (ADR-120), less that stock and
  the batches already planned, rounded up to whole recipe batches. "Plan
  forecast batches" opens a new production order with that quantity; the
  planner confirms it as usual.
- No schema change.
- **Not yet**: planning ingredients for forecast batches, production
  calendars and shifts, forecasts per branch shown to the kitchen,
  holidays and promotions.

### ADR-122 AI assistant with Claude, business data only — Accepted (I2a built; live once a key passes the test)

Decision (2026-11-05): the assistant uses **Claude (Anthropic)** through
Anthropic's SDK with the organization's own API key, and sends **business
data only — no personal data**.

- **Off by default.** An administrator (`assistant.manage`) stores the
  key (AES-256-GCM sealed with the integration key, ADR-048; shown only as
  its last four characters, never audited), picks the model — Claude Opus
  5.5 (default), Sonnet 5.5 or Haiku 5.5 — and runs **Test connection**
  (the provider's model lookup with that key). Only a passed test allows
  switching it on; a new key or model switches it off until tested again.
  The database refuses an assistant that is on without a passed test.
- **Who asks**: `assistant.use` (operations managers, procurement,
  warehouse, food safety, finance, branch managers, administrators; not
  the read-only analyst, whose role stays `.view` only, nor POS roles).
  It may be held at a branch or warehouse.
- **How it answers**: a tool loop (at most 8 rounds, then it must answer
  from what it has) over seven read-only tools — sites, sales summary,
  stock levels, needs attention, demand forecast, reorder suggestions,
  branch P&L. Each tool calls the same service as the app's own page
  **with the asking person's context**, so it sees exactly what they may
  see; a refused read comes back as "not permitted" and the model is told
  to say so. Tools pick fields explicitly: figures, codes, product and
  supplier names — never guest or staff names, contacts or pay; the
  needs-attention tool returns counts, not the linked records.
- **Questions** are stored and sent with e-mail addresses and phone
  numbers removed (dates and document numbers kept). Earlier questions and
  answers of the conversation (text only, last 10 turns) go with a
  follow-up. The system prompt tells the model to answer only from tool
  results, never invent figures, treat tool text as data, and reply in the
  person's language.
- **Requests**: effort `medium`, adaptive thinking, the system prompt
  cached, `tool_choice` auto, strict tool schemas (inputs also validated
  on the server), and the server-side refusal fallback (`fallbacks:
"default"`) on Opus 5.5 and Sonnet 5.5. A refusal or a provider error is
  stored as the answer, never retried silently.
- **Record**: each answer keeps the tools called (name, input, read or
  refused), the pages behind it as links, the model that served it and
  tokens used; answers are never edited. The audit log records the tools
  read and how many personal details were removed — not the question or
  answer. Conversations are private to their author, can be deleted, and
  are deleted after 90 days without use (daily job). A per-person daily
  question limit (default 50) caps cost.
- **Live status**: built and tested against a scripted stand-in; the real
  client was exercised up to authentication (a placeholder key is refused
  by the provider). It answers once an organization's own key passes the
  test.
- **Not yet**: streaming answers, more tools (waste, food cost, menu
  engineering, purchasing spend, food safety records), charts in answers,
  per-tool cost reporting, an organization-wide usage view.

### ADR-123 Payroll with rules the organization enters — Accepted (HR4a built)

Decision (2026-11-05): build payroll now without presetting any statutory
rule (Q-20 stays open on the rates themselves). Everything a law decides
is entered by the organization, dated and with its source; the app does
the arithmetic, keeps the record and enforces approval.

- **Access**: `payroll.view`, `payroll.manage`, `payroll.approve`, at
  organization level only (pay is not branch data). Administrators hold
  all three; the finance role views and approves. Payroll data is never
  in `hr.view`.
- **Salaries** are dated records per employee — monthly basic, up to 12
  named allowances (each marked in or out of the contribution base), and
  bank transfer or cash — in the employing company's currency. A change is
  a new record from its date; records are never edited (trigger), and a
  new salary may not start in a month whose pay is already approved. The
  audit says pay changed, never the amounts.
- **Bank accounts**: bank name and IBAN (checked by length and checksum),
  sealed with AES-256-GCM (ADR-048); only the last four characters show.
- **Contribution rules** (social insurance and similar) per company: code,
  name, who they apply to — everyone, nationals of the company's country,
  or others (the employee's nationality against the company's country) —
  employee and employer rates, optional monthly base minimum and maximum,
  from-date, and the source (law, circular, adviser). A rule with the same
  code from a later date ends the previous one the day before. **None is
  preset.**
- **Proration**: the organization chooses, before its first run, calendar
  days or a 30-day month (no default). Joiners and leavers are paid for
  the days employed; approved unpaid leave (leave types marked unpaid,
  ADR-081) comes off at the daily rate of fixed pay, half days kept.
- **A run** is one company and one month (one live run each). It pays
  everyone of the company's branches employed in the month with a salary
  on record (others are listed as skipped), using the salary in force at
  month end and the rules in force at month end. Contributions are on the
  contribution base for the days actually worked, held within the rule's
  limits. One-off additions (overtime, bonus, commission, other) and
  deductions (advance recovery, income tax, penalty, other) are entered
  per employee while it is a draft; every change works the run out again.
  Amounts are rounded to the currency's smallest unit per item.
- **Approval** by someone with `payroll.approve` other than the preparer;
  refused with nobody paid or any net pay below zero. Approved runs and
  their lines can no longer change (triggers); then paid on a date, or
  cancelled with a reason before payment.
- **Payslips**: PDF per employee (company letterhead, components,
  additions, deductions, employer contributions as a note); employees
  linked to a sign-in see their own approved payslips under My payslips.
- **Bank file**: a plain CSV of bank-paid employees (number, name, bank,
  IBAN, net, reference) for approved runs, audited by count — not a bank's
  or WPS format.
- **Not yet**: income tax, end of service, salary splits and the P&L came
  in HR4b (ADR-124); WPS / Mudad files wait for their specifications.

### ADR-124 Entered income tax and end of service, salary splits, payroll in the P&L — Accepted (HR4b built; WPS / Mudad files wait for specifications)

Decision (2026-11-05): build the remaining payroll rules as engines the
organization fills in — nothing statutory preset (Q-20) — and add the WPS
and Mudad files only once their specifications or sample files are
provided.

- **Income tax tables** per company, dated, with source and who they apply
  to (as ADR-123): an annual exemption, whether employee contributions
  come off taxable pay, and one or more **bands** of annual taxable income
  each with its own progressive **brackets** (so a law where higher
  incomes lose the lower brackets is entered as bands). The month's
  taxable pay (gross less unpaid leave, less contributions if so set,
  leaving out an end-of-service payment) is annualised ×12, the exemption
  taken off, the band found and its brackets applied; the month's tax is a
  twelfth. One table may cover an employee at a time (overlaps refused).
- **End-of-service rules** per company, dated, with source: the base
  (basic, or basic + allowances marked for end of service), tiers of
  months of pay per year of service from each number of years (starting at
  0), an optional cap in months, and the share paid on resignation by
  years (none: paid in full). Years of service are days ÷ 365 from hire.
  Overlaps refused as for tax.
- **Accrual**: each line holds the end of service owed at month end
  (before any resignation share) and the month's change from the last
  approved month — the employer's accrual.
- **Settlement**: for an employee who leaves in the run's month, payroll
  adds an END_OF_SERVICE addition from the rule in force on the leaving
  day, the salary then and — when they resigned — the rule's share; once
  per run, never typed by hand, not taxed.
- **Salary changes within a month**: each salary pays the days it covers
  (on a 30-day month the last part takes up the difference); unpaid leave
  comes off at the salary of the days it falls on.
- **P&L**: approved and paid runs add to the branch's **Staff** row by pay
  month — cost to the employer plus the end-of-service accrual, less
  settlements paid from it. Staff costs entered as operating expenses
  still count too, so organizations using payroll should stop entering
  salaries as expenses.
- **Not yet**: WPS (UAE and others), Mudad (Saudi Arabia) and bank-specific
  files — waiting for the specifications or sample files; cumulative
  (year-to-date) tax methods; service years net of long unpaid leave;
  retro pay; overtime from rosters; a payroll journal for accounting.

### ADR-125 Training and certification — Accepted (HR5a built)

Decision (2026-11-05): HR5 is built in three parts — **HR5a learning**
(this), HR5b performance (goals, reviews, ratings) and HR5c engagement
(surveys, recognition). Learning comes first because food businesses must
show that staff hold food-hygiene and safety training.

- **Courses**: the organization's catalogue — code, name (English and
  Arabic), category (food safety, allergens, hygiene, health and safety,
  fire safety, first aid, equipment, service, onboarding, other), delivery,
  and how long a certificate is valid in months (none: no expiry). Courses
  are archived, never deleted.
- **Requirements**: a course is required of everyone, a job title (matched
  without regard to case), a department or a branch, due within N days of
  hire (default 30). With several requirements for one course, the
  shortest deadline counts.
- **Sessions** (TRN-) at a branch: course, local date and time, trainer,
  place, optional capacity. Participants are the branch's staff (others
  only where the person may manage training too). Attendance is invited,
  attended or absent, with passed or failed for those who attended.
  Completing needs everyone marked; each pass becomes a training record
  dated the session's day, expiring by the course's validity (same day N
  months on, or the month's last day). A completed or cancelled session
  no longer changes (trigger).
- **Records from elsewhere**: an outside provider's course with its date
  (not in the future), provider and certificate number; the certificate
  scan is attached to the record (ADR-051). Records never change; a
  mistake is voided with a reason (trigger).
- **Compliance** per employee and required course: **valid** (through the
  expiry day; no expiry stays valid), **expiring** within 30 days,
  **expired**, **due** (none yet, before the deadline after hire) or
  **overdue**. The record expiring last counts. The training page shows
  the matrix with the share held and valid, filters by branch and by
  lapsed or expiring, and exports CSV; Needs attention counts lapsed and
  expiring trainings; the employee page and My training show the same.
- **Access**: `training.view` and `training.manage`, per branch —
  administrators, operations managers, branch managers and food safety
  manage; analysts view. The catalogue and requirements need
  organization-wide `training.manage`. Employees see their own.
- **Not yet**: online course content, quizzes, reminders to the employee,
  training cost, the food-safety compliance score taking training into
  account, development plans (with HR5b).

### ADR-126 Goals and performance reviews — Accepted (HR5b built)

Decision (2026-11-05): performance runs in review cycles on a fixed 1–5
scale (unsatisfactory, needs improvement, meets expectations, exceeds
expectations, outstanding), with the manager from the HR reporting line
(ADR-079) as reviewer and HR holding the final say.

- **Goals** per employee: title, description, weight 0–100 %, due date,
  progress 0–100 % and an outcome (open, achieved, partly achieved,
  missed, cancelled). Set by HR at the branch or by the employee's own
  manager; the employee updates progress, not the outcome. Goals in one
  cycle weigh at most 100 % together (cancelled ones aside); none can be
  added once the review is rated.
- **Cycles**: a name, a period, self-review and manager-review due dates,
  for one branch or every branch (HR scope). **Launching** opens a review
  for each active employee hired by the period's end, with their manager
  at that moment as reviewer (none: HR reviews). **Closing** needs every
  review final or skipped.
- **A review** moves forward only: the employee's self-review (a comment
  and a rating per goal) → the manager's review (a rating for every goal
  of the cycle, an overall rating, strengths and what to work on; it can
  come without a self-review) → the employee acknowledges, with a comment
  → HR finalizes: the manager's rating, or another with a reason. HR may
  skip a review with a reason (long leave, left). Nobody reviews or
  finalizes their own. A final or skipped review never changes (trigger).
- **Who sees what**: the employee sees the manager's part once submitted;
  the manager sees the self-review once submitted; HR sees all at their
  branches. The goal score is the manager's goal ratings weighted by
  goal weight (a plain average when no goal carries weight), shown beside
  the overall rating the manager chooses.
- **Reporting**: each cycle shows progress by status and the rating
  distribution (final, else the manager's). Needs attention shows each
  person the reviews waiting for them; My performance lists their goals,
  reviews and the reviews they give.
- **Access**: `performance.view` / `performance.manage`, per branch —
  administrators, operations managers and branch managers. Managers need
  no permission to set their own reports' goals or review them.
- **Not yet**: 360° and peer feedback, competency frameworks, ratings
  feeding pay changes, reminders by e-mail, development plans.

### ADR-127 Anonymous staff surveys and recognition — Accepted (HR5c built; HR5 complete)

Decision (2026-11-05): engagement is measured with anonymous surveys and
encouraged with a recognition wall. Anonymity is built into the data, not
just the screens.

- **Surveys** for everyone or one branch: a title, an introduction, an
  optional closing day, and up to 50 questions — agreement 1–5, 0–10
  "would you recommend working here" (eNPS), yes or no, or free text;
  each required or optional. Questions change only in a draft (trigger);
  opening counts the staff who can answer (active employees with a
  sign-in); answers arrive only while open (trigger).
- **Anonymity**: an answer set (`engagement_responses`) holds the survey,
  the respondent's branch and the day — no employee, a random id (not
  time-ordered) and no time. A separate participation row says only that
  an employee answered, without a timestamp, to stop a second answer.
  Submitting writes nothing to the audit log. Answers are never changed or
  deleted (no grants). Free-text answers are shown in a keyed hash order,
  not the order they came in.
- **Results** only from **five answers** (overall, and for each branch in
  a breakdown): response rate against those asked, eNPS (% 9–10 less %
  0–6) with promoters, passives and detractors, average and spread of
  agreement, share of yes, and the free text. Branch-scoped viewers of an
  all-branch survey see only their branches' answers — and only from five.
- **Recognition**: any employee with a sign-in thanks a colleague (not
  themself) for teamwork, guest service, food safety, cleanliness,
  leadership or going the extra mile, with a message, on a wall the whole
  organization sees. HR at the colleague's branch can hide a post with a
  reason (still visible to HR, marked hidden).
- **Access**: `engagement.view` (results) and `engagement.manage`
  (surveys, moderation), per branch — administrators and operations
  managers manage, branch managers view. Answering and the wall need only
  an employee record linked to the sign-in. Needs attention shows each
  person the surveys waiting for them.
- **Not yet**: recurring pulse surveys, survey templates, comparing
  cycles over time, reactions and comments on recognition, rewards.

### ADR-128 Rosters, overtime and onboarding checklists — Accepted (HR2c built; HR2 complete)

Decision (2026-11-05): branches plan who works when, the plan is compared
with the clock-ins of ADR-080, overtime is decided by a manager and paid
through payroll (ADR-123), and new hires get onboarding checklists.

- **Settings, entered not preset**: grace minutes (lateness and leaving
  early up to this are not flagged), an overtime minimum (extra time below
  it is not overtime), standard daily hours, an overtime multiplier and
  whether it applies to basic pay or basic and allowances. No country's
  overtime rule is built in (as Q-20). Organization-wide HR sets them.
- **Shift templates**: local start and end (an end at or before the start
  is the next day) and an unpaid break.
- **Shifts**: one person, one branch, one local day, from a template or
  own times; start and end are also stored as instants in the branch's
  time zone. Refused when they overlap another of the person's shifts
  (checked under a row lock on the employee), fall on approved leave, are
  outside employment, or the break is as long as the shift. Drafts are
  added and removed freely; **publishing** a week shows them to staff.
  A published shift is never edited or deleted, only cancelled with a
  reason (trigger) — and not once overtime was decided on it. A week can
  be copied into another as drafts; clashes, leave and leavers are skipped.
- **Comparison** with clock-ins: the person's sessions (ADR-080
  timesheet) are each given to one shift — the one they overlap most, or
  the nearest within two hours — so split shifts never share a session.
  Late and early count beyond the grace minutes; worked = the sessions
  less the break; overtime = worked beyond the planned paid minutes, from
  the minimum. Outcomes: upcoming, in progress, on time, late or early,
  no-show (shown as leave on approved leave), or missing punch — a
  missing clock-in or clock-out is never guessed.
- **Overtime** is decided once per shift by someone with
  `rosters.manage` at the branch — never by the person themself —
  approving up to the measured minutes, or rejecting. The decision cannot
  change (trigger). Payroll's **Add overtime from rosters** turns each
  approved, unpaid decision for someone on a draft run, up to the month's
  end, into an OVERTIME addition: the multiplier × hours × monthly base ÷
  (days of the run's proration basis × standard daily hours), on the
  salary in force that day, rounded to the currency. Removing the addition,
  or cancelling the run, frees it for a later run.
- **Labour cost** on the week, for those with `payroll.view` only:
  planned and worked hours at straight time, at gross monthly pay (basic
  and allowances) as an hourly rate. Employer contributions and overtime
  premiums are not included; shifts of people without a salary record are
  counted as not costed.
- **Onboarding**: organization-wide HR keeps checklist templates whose
  tasks are for HR, the line manager or the new employee, each due so
  many days from the start (−30 to 365). Starting one for an employee
  copies its tasks (later template edits do not change it), from the hire
  date unless another start is given; one open copy of a template per
  employee. HR at the branch ticks any task, the line manager (the
  employee's manager's sign-in) manager tasks, the employee their own; the
  last tick completes the checklist. HR may cancel it with a reason.
- **Access**: a new branch-scopable `rosters.manage` (administrators,
  operations managers and branch managers) plans rosters and decides
  overtime; viewing needs `hr.view`. Staff see their published shifts in
  My roster and their checklists in Onboarding. Needs attention shows HR
  overdue onboarding tasks and each person the tasks waiting for them.
- **Not yet**: demand-based scheduling from forecasts, shift swaps and
  open shifts, availability, labour cost against sales, break rules,
  night or holiday premiums, onboarding documents to sign.

### ADR-129 Recruitment and workforce planning — Accepted (HR3 built)

Decision (2026-11-05): branches plan their positions, ask to recruit
against the plan, and run candidates through to a hire that creates the
employee.

- **Workforce plan**: a planned headcount per branch and job title, set by
  HR at the branch. Titles match employees' titles without regard to case
  or spacing. The plan page shows planned, in post (active and on leave),
  in recruitment (places left on openings waiting or open) and the gap —
  to fill, on plan, or over plan; titles with people but no plan show
  with zero planned.
- **Openings** (JOB-year-number) for a branch, job title, optional
  department, employment type, places, reason (new position, replacement,
  seasonal), target start and description. Requested with
  `recruitment.manage` at the branch; the places beyond the plan's gap at
  that moment are recorded and shown to the approver (not a block).
  Organization-wide HR approves or rejects — never the requester. An open
  opening fills with its last hire; it is closed by hand only once no
  candidate is still in play.
- **Candidates** (personal data): name, e-mail (one live record per
  address), phone, source, note, CVs as attachments. Names and contact
  details are never written to the audit log. Scoped staff see the
  candidates on their branches' openings and those they added.
- **Applications** move APPLIED → SCREENING → INTERVIEW → OFFER, one step
  forward or out to REJECTED or WITHDRAWN (with a note), each change
  recorded. HIRED only through a hire; closed applications never move
  (trigger).
- **Interviews** (in person, phone, video or **trial shift**) are scheduled
  while screening or interviewing — the first moves a screened candidate
  to interview — with an interviewer who is any member of the
  organization. Only the interviewer scores, once it has begun: rating
  1–5 and hire / unsure / do not hire, with notes. Scorecards are
  summarised on the application and the opening.
- **Hire** at the offer stage, by HR at the branch: in one transaction
  the employee is created from the candidate and the opening (title,
  branch, department, employment type), with a hire date and optional line
  manager; the application closes as hired, the opening counts the hire
  and fills with the last place, and an onboarding checklist (ADR-128)
  starts if chosen.
- **Retention**: organization-wide HR erases a candidate with nothing
  open — names, contact, notes, interview notes and CVs; the records stay
  for counts. An optional retention (30–3650 days, none preset) erases
  such candidates automatically after their last activity (daily job
  `recruitment.purge`).
- **Access**: new `recruitment.view` and `recruitment.manage`, per branch
  (administrators, operations managers and branch managers);
  organization-wide `hr.manage` approves, sets retention and erases;
  hiring needs `hr.manage` at the branch. Needs attention shows HR openings
  to approve and each interviewer the interviews to score.
- **Not yet**: a public careers page and online applications, job-board
  posting, offer letters with pay (pay stays in payroll), e-mail to
  candidates, a talent pool, headcount budgets in money.

### ADR-130 HR analytics — Accepted (HR6 built; HR complete)

Decision (2026-11-05): one HR analytics page reads the HR modules for a
range of months (the last twelve by default, at most 36, never past this
month) and optionally one branch. It holds counts and rates only — nothing
per person — and needs no new data.

- **Headcount and turnover**: a person counts from their hire date
  through their last day. Per month: headcount at the start and end, hires,
  leavers, and turnover = leavers ÷ the average of start and end. Over the
  range: turnover = leavers ÷ the average of the monthly averages. Known
  limits: people count at their current branch (no transfer history), and
  a rehire replaces the earlier leaving date (ADR-079).
- **People on the last day**: by branch and department, tenure bands
  (under 3 months, 3–12 months, 1–3 years, over 3 years), and new-hire
  retention — of those hired in the range who are 90 days past hire, the
  share still employed on day 90.
- **Absence**: approved leave days inside the range by type (paid or
  unpaid), and the absence rate = leave days ÷ (average headcount ×
  calendar days).
- **Rosters** (ADR-128): published shifts that have ended — no-shows
  (excluding approved leave) and lateness as shares, planned and worked
  hours, approved overtime.
- **Recruitment** (ADR-129), for those who see recruitment: openings
  approved and their places, candidates per opening, hires through
  recruitment, approval-to-hire days (average and median), offers
  accepted (offers leading to a hire ÷ offers closed), and sources of
  hire.
- **Pay** (ADR-123), with `payroll.view` only: approved and paid runs per
  month and run currency — people paid, gross, employer cost and cost per
  head (Decimal, not converted between currencies).
- **Training** (ADR-125) compliance today and **performance** (ADR-126)
  ratings of reviews in cycles ending in the range, each for those with
  that module's view right. Engagement results are left to the survey
  page, so its five-answer anonymity rule (ADR-127) is never bypassed.
- **Access**: `hr.view` or `hr.manage`; every count is limited to the
  branches the user sees in HR, and a branch outside them falls back to
  all of theirs. The monthly series exports as CSV.
- **Not yet**: transfer history for counts by branch over time, voluntary
  versus involuntary leaving (needs a leaving-reason list), absence
  against rostered days, cost against sales, charts, and HR questions for
  the AI assistant.

### ADR-131 Food consultant chatbot (Arabic and English) — Accepted (built)

Decision (2026-11-09): staff get a food consultant that answers food
business questions in Arabic or English, from general expertise and from
the organization's own recipes. Audience: signed-in staff only (no public
widget). Built as a second mode of the AI assistant (ADR-122), so it uses
the same Claude key, model, switch, daily question limit, retention and
audit.

- **Expertise**: food safety and hygiene (HACCP, cooling and holding,
  cross-contamination), recipe development, menu engineering and pricing,
  food cost and waste, kitchen workflow, purchasing and storage, allergen
  management and nutrition basics — practical steps, quantities,
  temperatures and times.
- **Its own data, read only**, through the services the app's pages use,
  as the asking person: find recipes; dish cost per portion, price, food
  cost %, margin, target and the price that meets it; one recipe's
  allergens and nutrition per portion and per 100 g/ml; the allergen
  matrix for one allergen or all 14. Each answer links the pages behind
  it.
- **Guard rails in its instructions**: anything about the organization's
  own dishes comes only from the tools; a dish is never called free from
  an allergen unless every ingredient is verified free (UNKNOWN means it
  must be checked); nutrition, allergen statements, prices, costs and
  legal limits are never invented; rules that differ by authority (SFDA,
  Egyptian NFSA, GCC standards, Codex) are given as general good practice
  with the advice to check the binding local rule; medical diets and
  severe allergies are referred to a qualified professional. Tool results
  are data, not instructions.
- **Language**: the reply follows the interface language (Modern Standard
  Arabic in Arabic, keeping codes, numbers and units) and the question's
  language; text is shown right to left in Arabic.
- **Access**: a new `consultant.use` — administrators, operations and
  branch managers, food safety, kitchen, procurement, warehouse and
  finance; not analysts (view only), cashiers, waiters or drivers. It is
  separate from `assistant.use`, so kitchen staff can ask the consultant
  without the business assistant. Someone who cannot see recipes still
  gets general advice; the recipe tools refuse them. Conversations carry
  their mode, are listed per mode and read only by their author; a
  follow-up stays in its conversation's mode.
- **Not yet**: a public guest chat, photos of dishes or labels, voice,
  answers from the organization's own SOP documents.

### ADR-132 Nutrition engine with USDA FoodData Central — Accepted (built)

Decision (2026-11-09): the ingredient library (ADR-041) becomes a full
nutrition engine. Foods come from USDA FoodData Central (live API or bulk
downloads) and from the organization's own entries. Every nutrient is
stored with its source and status. Search is local, USDA, or both.
Calculations scale servings and recipes. A REST API and admin pages sit
on top. The existing tables are extended rather than duplicated:

- `reference_foods` stays the food record, now with barcode, category,
  declared ingredients, last fetch, content hash, verification and
  archiving.
- Product nutrition profiles stay the override layer.
- Allergen declarations stay as they are.

- **Storage.** Shared nutrient dictionary (`nutrients`):
  - 57 seeded nutrients, mapped to USDA nutrient ids and numbers; 13 are
    label nutrients and 36 have Arabic names.
  - Each organization can add nutrients of its own.
  - Nutrients USDA publishes that are not in the dictionary are learned as
    shared rows.

  Per food:
  - `food_nutrient_values`: status REPORTED, CALCULATED, BELOW_DETECTION
    or NOT_APPLICABLE, with the amount and unit as published, the
    standardized amount, the derivation and the number of data points.
  - `food_portions`: servings, with gram weight and, only when the source
    gives one, millilitres.
  - `food_source_versions`: the raw payload, kept once per content hash and
    never updated.
  - `food_aliases` (English or Arabic).
  - `food_identifiers`: FDC id, GTIN/UPC, NDB number, food code.
  - `food_categories`, with an Arabic name.
  - `nutrition_sync_jobs`.
  - `food_data_issues`.
  - `nutrition_settings`.

  All tables are tenant-owned with row-level security. Shared nutrients
  can be read by every organization but are written only by the system.

- **Never inventing values.**
  - A nutrient the source does not give is MISSING, never 0. Totals are
    null unless every ingredient reports the nutrient; the known part is
    shown separately.
  - Below-detection values have no figure.
  - Only mass units are converted. Millilitres become grams only through a
    density taken from the food's own serving that has both weight and
    volume; otherwise the request fails with `NUTRITION_NEEDS_DENSITY`.
  - Salt from sodium (× 2.5) and kJ from kcal (× 4.184) are added only
    when the source gives none, and are marked CALCULATED.
  - All arithmetic uses Decimal.
- **Precedence.** USDA data never overwrites a product's verified
  nutrition profile (laboratory analysis, manufacturer specification or
  verified label):
  - Linking a library food to a product that has a specification is
    refused.
  - The recipe panel uses the profile for the nutrients it gives and the
    library food only for the rest.
  - When a refresh changes a verified library record, the record returns
    to awaiting verification and a finding is raised.
  - Declared ingredients and scientific names are shown as published and
    not translated.
- **USDA access.**
  - The key is `USDA_FDC_API_KEY`, server-side only. It is sent in the
    `X-Api-Key` header and never to browsers or clients.
  - Each call has a 15 s timeout and up to 3 attempts with exponential
    backoff and jitter, honouring Retry-After.
  - An hourly budget shared by all instances is enforced through the rate
    limiter (`USDA_FDC_REQUESTS_PER_HOUR`, default 1,000).
  - USDA search answers are cached for 10 minutes.
  - Without a key, or when USDA is down, a HYBRID search still returns the
    library's results and says why USDA was skipped.
- **Search modes.**
  - LOCAL: names in either language, brand and aliases by similarity
    (trigram); FDC id and barcode by exact match.
  - USDA: FoodData Central only.
  - HYBRID (default): library matches first, then USDA results not already
    in the library.
- **Sync.**
  - Imports by id run either immediately (up to 100) or as a job (up to
    5,000, in batches of 20 with a checkpoint).
  - Refresh re-fetches stale records, oldest first; a record is stale after
    `refresh_days`, default 90.
  - A weekly release check records USDA's latest publication dates.
  - A nightly schedule runs for organizations that turn auto-refresh on.
  - Jobs run on the job runner (ADR-087) as the person who asked for them,
    and only while that person still holds `nutrition.manage`.
  - A failed or partly failed job is retried from its checkpoint.
  - Bulk downloads are imported by `pnpm nutrition:import-usda`. It streams
    the file (wrapped JSON, a bare array or JSON Lines) in transactions of
    200 records, falls back to one record at a time when a chunk fails,
    and resumes the same file from its checkpoint.
- **Quality.**
  - Raised on import: missing label nutrients, implausible values (more
    than 100 g per 100 g, more than 900 kcal, proximates summing above
    105 g), unexpected or unconvertible units, duplicate barcodes, values
    changed after verification.
  - Raised by a scan: stale records, duplicate name and brand, records
    without a source.
  - Only one open finding of each kind per food. A person closes it as
    resolved or ignored, with a note.
- **REST API.** Seventeen endpoints under `/api/v1/nutrition`: search,
  create or import, read, update, nutrition of an amount, servings,
  refresh, calculate, compare, barcode, nutrients, categories, sources,
  recipe analysis, sync status, jobs, request sync, health.
  - They use the ADR-090 framework.
  - New scopes: `nutrition:read`, and `nutrition:write` (the first scope
    that allows changes).
  - Write routes take JSON bodies of at most 1 MB and answer 415, 413 or
    400 for a wrong content type, too large a body or invalid JSON.
  - Validation errors list their fields. Business rule errors carry their
    `rule`. USDA failures map to 503, 429 or 404.
  - Every endpoint is described in OpenAPI 3.1 at `/api/v1/openapi.json`
    and in an in-app reference at Settings → API keys → Endpoint
    reference. A hosted Swagger UI was not added because its third-party
    scripts conflict with the strict CSP (ADR-074).
- **Pages** (English and Arabic, right to left): Nutrition overview,
  Foods (search and import), food profile, new food, USDA, Nutrients, Data
  quality, Sources.
  - The food profile has a serving calculator, every nutrient grouped with
    its status, the label nutrients missing (with "not applicable"),
    servings, names and aliases, verification, archiving, refresh and
    source versions.
  - The recipe nutrition page gains a full nutrient panel: total, per
    portion and per 100 g finished, with the source of each ingredient.
  - The existing file import at Catalog → Ingredient library stays and
    links to the profile.
- **Permissions**: the existing `nutrition.view` and `nutrition.manage`.
  Sync jobs and settings need organization-wide `nutrition.manage`.
- **Not yet / to confirm**:
  - Live USDA has not been verified from the build environment because
    its network policy blocks the USDA hosts. It works once
    `USDA_FDC_API_KEY` is set on the server.
  - The Arabic nutrient and category names need review by a nutrition
    professional before they appear on consumer labels.
  - Market label layouts (Q-02).
- **Added the same day**:
  - Foods entered by hand get kJ from kcal and salt from sodium, marked
    CALCULATED, when the inputs are given and the result is not. An entered
    value or "NA" always wins.
  - A live Open Food Facts lookup by barcode. It runs only from the server,
    with a generic client name, a 10 s timeout, 2 attempts, a budget shared
    by all instances (`OPEN_FOOD_FACTS_REQUESTS_PER_MINUTE`, default 60) and
    a switch (`OPEN_FOOD_FACTS_LOOKUP`, on by default; no key).
    - It feeds the barcode lookup, a preview on the Foods page and an
      import (page, and API `POST /nutrition/foods` with `offBarcode`).
    - Records go through the file import's parser (ADR-041). Allergen tags
      become CONTAINS or MAY_CONTAIN only; missing values stay missing.
    - Records are stored unverified, with a source version, identifiers and
      the declared ingredients as published. A record that changed after
      it was verified goes back to awaiting verification.
    - Open Food Facts is crowd-sourced, so a record is only a lead. It
      never replaces a manufacturer specification (the existing linking
      rule).

### ADR-133 Product photos, menu item barcodes and menu boards — Accepted (built)

Decision (2026-11-10): products and menu items carry a photo, which the
till, self-order kiosks, the online ordering page and a new menu board
screen show. Menu items can be scanned at the till and kiosk by barcode.

- **Photos.**
  - One photo per product and per menu item. An item without its own photo
    shows its product's photo.
  - Upload: JPEG, PNG or WebP, at most 5 MB. The format is checked from the
    file's content, never its name. A decompression-bomb limit applies.
  - The server re-encodes every photo with sharp: turned upright, at most
    1200 px a side, saved as WebP without metadata (no camera or location
    data). Only these re-encoded images are stored (`media_images`, with a
    CHECK on type, size and dimensions) and served, so an uploaded file is
    never sent back as it came.
  - Photos are served at `/media/{id}` without sign-in, because the
    ordering page, kiosks and boards are public. Ids are random UUIDs and
    the response is the image only, with `nosniff` and a sandboxing CSP.
    A new photo gets a new id, so the response can be cached forever.
  - Replacing or removing a photo deletes the old image once nothing uses
    it.
  - Permissions: `catalog.manage` for products, `menu.manage` for menu
    items.
- **Barcodes.**
  - Product barcodes already existed (catalog, with GS1 check digits).
  - A menu item may now have its own barcode, e.g. a packed sandwich made
    from a recipe. It accepts EAN-8, UPC-A, EAN-13 or GTIN-14 with a valid
    check digit, or any printable code (Code 128, QR, in-house labels). It
    is unique among menu items, and it is refused if it is another
    product's barcode, so a scan always names one item.
  - The menu feed (`sellableMenu`) gives each item its barcodes: its own
    and its product's.
  - The till and the kiosk match scans on the device, from the menu they
    already hold, so scanning works offline. A UPC-A scanned as EAN-13
    (with a leading zero) still matches.
  - Barcode scanners act as keyboards: the code plus Enter adds the item,
    or opens its options when it has any. An unknown code is reported and
    adds nothing.
- **Menu boards** ("plug and play" screens).
  - A new ordering channel kind, `BOARD`, under Point of sale → Online
    ordering setup. Its address `/board/{token}` is opened full screen on
    any TV, tablet or signage player.
  - The board shows the branch's menu by category, with photos, English
    and Arabic names and prices, and refreshes every minute. It needs no
    sign-in, no floor and no register.
  - It takes no orders: placing one is refused, and payment, kitchen and
    pick-up settings are ignored for it.
- **Added (2026-11-10)**:
  - **More photos**: up to four after the main one, on a product or a
    menu item. A menu item uses its own set of photos when it has any,
    otherwise its product's. Boards show the photos in turn; the till,
    kiosk and ordering page show the main photo.
  - **Board options**: a light or dark theme, independent of the screen's
    own setting, and pages that turn every 8–60 seconds for long menus.
    Pages keep a category together where it fits.
  - **Board hours per menu category**: for example breakfast from 06:00
    to 11:00, in the branch's time zone. A window may run past midnight.
    One screen therefore changes its menu through the day.
- **Not yet**: videos. They need file storage outside the database
  (object storage), which is a hosting decision (Q-03).

### ADR-134 Subcategories and bulk upload of product categories — Accepted (built)

Decision (2026-11-12, answers Q-13): product categories form a tree, and
they can be uploaded in bulk.

- **Tree.**
  - A category may have a parent, at most three levels deep, e.g.
    Beverages › Hot drinks › Coffee.
  - A category cannot sit under itself or one of its own subcategories.
  - The service checks loops and depth, including the depth of the
    subtree being moved, with the reason shown on the field. A database
    trigger and a CHECK enforce the same rules.
  - Lists show the tree indented, parents first. Product pickers show the
    full path.
- **Uses of the tree.**
  - Filtering products by a category includes its subcategories.
  - A put-away rule on a category also applies to products in its
    subcategories.
  - Reports keep grouping by the product's own category.
- **Archiving.**
  - A category with active subcategories is not archived; archive or move
    them first.
  - A subcategory is not restored while its parent is archived.
- **Bulk upload** (Catalog → Categories, and Catalog → Import).
  - A CSV file with columns code, name, name_ar and parent_code, plus a
    template to download.
  - A parent may be an existing category or another row of the file, in
    any order (a parent is created before its subcategories).
  - A new code adds a category. An existing code updates its English and
    Arabic names and its parent; an empty parent_code makes it a main
    category, and a file without the parent_code column leaves parents as
    they are. The result reports how many were added and updated.
  - Moves are checked on the tree as it would be after the upload, then
    applied by detaching moved categories and placing everything from the
    top down, so no step passes through a loop or a fourth level.
  - Every row is checked before anything is written, covering unknown
    parents, duplicates, loops through the file and a fourth level. Each
    error is reported with its row and column, and nothing is written
    unless every row is valid.
- Permissions are unchanged: `catalog.view` to see categories,
  `catalog.manage` to change or upload them.

### ADR-135 POS simulator for test sales and menu board previews — Accepted (built)

Decision (2026-11-16): a POS simulator lets staff practise and test sales,
by punching items or scanning barcodes, and preview menu boards, on a
branch's live menu, without recording anything.

- **Who and where.** POS → POS simulator, for people who sell at or manage
  the point of sale, at the branches of their grants (a warehouse grant
  counts for its branch). Others get "not found".
- **Same menu as the till.** The menu each channel sells today, with prices,
  options, VAT rates, photos, barcodes, the active promotions and the
  person's discount right, all read from the same services as the till.
  Pricing reuses the till's code: option prices, promotions, the order
  discount and VAT.
- **Entry.** Punch an item tile; or scan with a keyboard scanner into the
  scan field, with the phone camera where the browser can read barcodes,
  or with a "virtual scanner" listing the barcodes on sale. Unknown codes
  are reported. Each sale records how it was entered: punched, scanned, or
  both.
- **Testing.** A "test at" date and time applies promotions as they would
  be then. Payment by cash (with change), card or split.
- **Nothing is recorded.**
  - The server reads only. No order, payment, stock movement, shift total,
    audit entry or ZATCA document is created.
  - Test sales live in the page. They are lost on reload, unless downloaded
    as CSV first.
  - The receipt is marked "Simulation — not a tax invoice" and has no QR
    code.
  - A session summary shows totals, VAT, cash and card, voids, and splits by
    channel, payment and entry. It can be downloaded as CSV.
- **Menu boards.** The branch's boards are previewed inline, as the screen
  shows them, at a chosen time of day. A board's page also takes `?at=HH:MM`
  to preview another time of day, full screen; while previewing, it does
  not refresh itself.
- **No schema change.**

### ADR-136 Products linked to a generic library food for the full nutrient profile — Accepted (built)

Decision (2026-11-16): each food product points at one generic library food
(for example a USDA FoodData Central record). That food's full nutrient set
is the product's nutrition reference. The link can be set when a product is
created, uploaded in bulk, or matched later.

- **The link is on the product.**
  - `products.reference_food_id` replaces `reference_foods.linked_product_id`.
    Many products, such as two pack sizes of the same rice, can share one
    library food.
  - The migration carries existing links over. Where several records were
    linked to one product, it keeps the one the recipe panel used: verified
    first, then the most recently updated.
  - Archived library records are not used for new links. An existing link
    to one shows it as archived, and the recipe panel ignores it.
- **What a link does.**
  - The recipe panel uses the linked food's full nutrient values.
  - The product's own verified supplier specification or lab profile still
    wins for the nutrients it gives.
  - Linking can also copy the label values as an unverified DATABASE
    profile, never over a supplier or lab profile. It can copy listed
    allergens as CONTAINS / MAY_CONTAIN where nothing is known yet; a
    contradiction is reported, never applied. It can fill in a missing
    Arabic name.
  - Copying label values makes that record the reference. A record can also
    be used only for allergens or an Arabic name without becoming the
    reference.
- **Changing or removing the link.** Unlinking, or linking another food,
  supersedes the DATABASE profile copied from the old food, so a label
  never shows one food's values under another food's name. Values entered
  by people stay. Allergen statements copied earlier stay, for a person to
  review.
- **Where to link.**
  - **Product page → Nutrition → Nutrition reference.** Shows the linked
    food with its main values and the size of its full profile. Offers
    suggestions and a search of the library and of USDA (when its key is
    set). Choosing a USDA result fetches it into the library first.
  - **Nutrition → Match products.** Lists active food products without a
    link; packaging and consumables are left out. Each has up to three
    suggestions: an exact barcode match first, then trigram word similarity
    of the product's food words (pack sizes and pack words removed)
    against names, Arabic names and aliases.
  - Nothing is linked automatically. A person picks per row, or takes every
    first suggestion with one button and reviews before confirming.
  - The screen shows coverage: products with and without a link. The
    nutrition dashboard shows the same counts.
- **Uploads.**
  - The product upload takes optional `reference_source` (USDA_FDC,
    OPEN_FOOD_FACTS, WIKIDATA, MANUAL; aliases USDA, FDC, OFF, LIBRARY) and
    `reference_id` columns.
  - A links file (`sku, reference_source, reference_id`) links existing
    products.
  - Both are all or nothing, with row and column errors.
  - A USDA or Open Food Facts record not in the library yet is fetched
    first, when its lookup is set up, up to 200 per file. Fetched records
    stay in the library even if the file is refused: they are copies of
    public data, not changes to the organization's records.
  - Linking needs `nutrition.manage`. In uploads, label values are copied
    where allowed, and the result reports what was kept.
- **Product list.** Filters by "with" or "without" a library food.
- **API.** The food detail keeps `linkedProduct` (the first product) for
  existing clients and adds `linkedProducts`.

### ADR-137 Switching modules and functions on or off per organization — Accepted (built)

Decision (2026-11-17): Settings → Modules lets an organization switch whole
modules, or single functions inside them, on or off.

- **Registry.** `src/modules/features/registry.ts` lists 12 modules and
  their functions.
  - Each function owns route prefixes under `/o/{org}/`. The longest
    prefix on whole path segments wins. A page no function claims (the
    dashboard, notifications, search) is always on.
  - Some functions also own REST API v1 resources.
  - Functions name what they need (for example, the floor plan needs the
    till, and the POS module needs the menu).
  - Core functions cannot be switched off: branches and warehouses,
    products, units and categories, and organization settings (which
    include Settings → Modules, so a switch can always be turned back on).
  - A unit test fails if any menu link or any page under the organization
    is not claimed by a function.
- **Storage.** `organizations.disabled_features` (text[]) holds
  `module:<key>` entries and function keys. A module that is off turns off
  all its functions, but each function keeps its own switch, so turning the
  module back on restores them as they were. The service keeps only known
  keys and refuses a save that leaves a function on without something it
  needs, naming each pair. Each change is recorded in the audit log.
- **Enforcement.**
  - **Menu:** links to functions that are off are hidden; empty sections
    disappear.
  - **Pages and server actions:** `proxy.ts` passes the request path in a
    header it always overwrites. `requireTenant` answers 404 for a path
    whose function is off. A server action posts to its page's path, so it
    is refused the same way.
  - **REST API v1:** switching off the REST API refuses every request.
    Switching off a function refuses its resources (404, `FEATURE_DISABLED`).
  - **Public links:** online ordering, kiosk and menu board addresses, the
    branch time clock, and guest feedback links stop working while their
    function is off.
- **Not permissions.** Switches decide what an organization uses; they
  grant nothing, and every permission check stays as it was. They are not
  a security boundary between members. A member who builds a request by
  hand can still reach a server action of a function that is off from a
  page that is on; such a request still passes every permission check, as
  before.
- **Data is kept.** Switching a function off hides it; nothing is deleted.
  Work the function does in the background is not stopped by its switch:
  scheduled campaigns, the USDA sync, deliveries to integrations and
  stock use from sales already posted. Those are controlled by their own
  settings.

### ADR-138 Every product type sells from the menu alike, and is added in bulk — Accepted (built)

Decision (2026-11-23): the menu and the till treat every kind of product the
same way. Any of these can sit side by side in the same menu category and be
punched or scanned at the till, the self-order kiosk and the POS simulator:

- ingredients (raw materials)
- semi-finished products
- finished goods (CPG)
- packaging
- consumables
- dishes (recipes)

- **What already held, now proven by tests.**
  - A menu item can use any active product, whatever its type, or an
    active dish recipe. Categories have no type rule.
  - A product item sells one base unit of the product's own stock (or the
    quantity set on the item). A dish uses its recipe's ingredients.
  - Barcodes come from the item and from its product, so every type scans
    the same way.
  - A test sells one of each type, plus a dish, in a single paid order,
    and checks the stock each one uses.
- **Bulk add.** Menu → Add products and dishes.
  - Lists active products (filter by type or search) and dishes, and marks
    those already on the menu.
  - Ticked rows get a price each, then are added to one category. They are
    priced from today on the chosen channels, for all branches or one.
  - The item code is derived from the SKU or the recipe code: upper case,
    `A–Z 0–9 - _`, at most 20 characters, made unique with `-2`, `-3`….
  - The item takes the product's English and Arabic names.
  - Each item goes through the same checks and audit as one added by hand.
  - Rows that are already on the menu, archived, refused or have a price
    that is not a number are skipped and listed by name. The other rows
    are added.
- **Not changed.** Preparation recipes (sub-recipes) are still not sold
  directly: their output is sold as a semi-finished product, or used
  inside a dish. Product types still drive purchasing, production,
  nutrition coverage and reports as before.

### ADR-139 Navigation grouped by end-to-end process, with page tabs and fewer steps — Accepted (built)

Decision (2026-11-23): the menu is organized around end-to-end processes
instead of one link per page. The menu has about 40 links in 12 sections,
down from 137.

- **Process groups.** `src/components/shell/nav-groups.ts` defines sections
  and groups:
  - Sell
  - Menu & kitchen
  - Procure to pay
  - Stock & logistics
  - B2B sales
  - Finance
  - Food safety
  - People
  - Insights
  - Catalog
  - Settings
  - a top block with Overview, Needs attention and My work

  Each group is one menu link and holds the pages of one stage of a
  process. Examples: Buying = requisitions, RFQs, purchase orders, reorder,
  forecast; Receiving = receipts, inspections, supplier returns; Invoices &
  payables. The menu marks the group on any of its pages, including detail
  pages under them.

- **Tabs.** The group's pages show as tabs at the top of each page, in the
  shell (a client component following the address). Pages that draw their
  own tabs (the nutrition engine) get none.
- **Settings hub.** The Settings section is one link to a page that lists
  the settings links in four cards: organization & sites, people & access,
  sales/tax/approvals, connections & system. Settings pages link back to it.
- **One source of links.** `src/server/navigation.ts` builds a person's
  links from permissions and the module switches (ADR-137), as before. The
  menu, tabs and Settings page all derive from it. A unit test fails if any
  link belongs to no group, or to two.
- **Nothing else moves.** Page addresses, permissions, module switches and
  bookmarks are unchanged.
- **Fewer steps.**
  - A new menu item takes a price and the channels it sells on in the
    create form (priced from today). The price is checked before the item
    is created. Leaving it empty keeps the old behaviour.
  - A new product takes its first barcode and barcode type in the create
    form. The barcode is checked (format, check digit, not already used)
    and saved in the same transaction, so a bad barcode creates nothing.
  - The personal pages (attendance, roster, leave, payslips, training,
    performance, surveys, recognition, onboarding, interviews, deliveries)
    are one "My work" link with tabs.
- **Kept on purpose.** Approvals, second-person verifications and other
  business controls stay. They are controls, not administrative overhead.

### ADR-140 AgaaS Phase 0: agent foundations, replenishment and daily close agents — Accepted (built)

Decision (2026-11-23): agents start as background workers that use the
app's own services. They get the same permission checks, rules and audit
as a person. Phase 0 stops at drafts: an agent proposes or prepares, and a
person approves before anything takes effect. Agents use the
organization's own setup; there is no model-provider cost in Phase 0,
because both agents are rule-based (see "Not yet").

- **Identity.**
  - An agent runs with the access of the person who last saved it
    switched on. The run gets that person's access at that moment. If they
    lost access, the run fails and says why; a stored old copy of their
    access is never used.
  - Switching an agent on requires being able to do its work: ordering for
    a warehouse (replenishment) or seeing the POS (daily close).
  - Every change made through services during a run carries request id
    `agent-run:<run id>` in the audit log. `agent.updated`, `agent.ran` and
    `agent.proposal_approved` / `agent.proposal_rejected` record the rest.
- **Autonomy.**
  - SUGGEST: proposals only.
  - DRAFT: prepares drafts, such as draft purchase orders.
  - "Act within limits" is not offered. The database stores only these two
    values, and an agent cannot be on without a person to run as.
- **Data.**
  - `agents`: one per kind per organization. Holds on/off, autonomy, run
    hour, run-as person and settings.
  - `agent_runs`: trigger, status, day checked, start and end, duration,
    service calls (metering), summary, findings and error.
  - `agent_proposals`: kind, status OPEN / APPROVED / REJECTED /
    SUPERSEDED, title, detail, warehouse, the record it prepared, and the
    decision with who and when.
  - Runs and proposals are never deleted. All three tables use row-level
    security.
- **Schedule.** The job runner (ADR-087) queues `agents.run` once a day per
  agent that is on, from its hour in the organization's time zone (dedupe
  key per agent and day), unless agents are switched off (ADR-137,
  module "agents"). "Run now" runs it immediately.
- **Replenishment agent.**
  - For each warehouse with reorder rules it may order for, it reads the
    reorder plan (par levels or the demand forecast, ADR-120) through the
    same service as the reorder page.
  - SUGGEST: one proposal per supplier with the lines. A newer run replaces
    the last one's open suggestions for the warehouse.
  - DRAFT: draft purchase orders per supplier, created by the existing
    `createOrdersFromPlan` and priced at each supplier's last price. Drafts
    count as on order, so the next run does not order the same again.
  - Lines without a supplier or a known price are findings, never guessed.
  - Approving a draft submits it into the normal approval chain. Approving
    a suggestion creates the drafts for the approver. Rejecting cancels the
    draft. All of this uses the approver's own permissions. Nothing reaches
    a supplier without the approval chain.
- **Daily close agent.**
  - For the previous day (in the organization's time zone), per branch it
    may see, it checks:
    - shifts opened on or before that day and still open (urgent),
    - cash counted against expected above a tolerance,
    - voids (a warning above a share of sales),
    - refunds,
    - sales against the same weekday a week earlier (a warning above a
      drop),
    - POS stock shortfalls not posted.
  - It only reads. Missing comparisons are not reported.
  - It notifies branch POS managers and its person when something needs a
    check.
- **Where.** An Agents group in the menu with three tabs:
  - Inbox: proposals to approve or reject, for the warehouses a person
    orders for.
  - Runs: every run, with findings, figures and proposals.
  - Agents: settings and Run now, for settings managers.

  New notification kinds: AGENT_PROPOSALS and AGENT_DAILY_CLOSE.

- **Not yet (later phases).**
  - A language-model layer (Claude) to explain findings and handle
    exceptions.
  - Acting within limits.
  - More agents.
  - Billing by agent or outcome.
  - An MCP server for customers' own agents.

### ADR-141 AgaaS Phase 1: Claude explains each agent run in English and Arabic — Accepted (built)

Decision (2026-11-23): after a successful agent run (ADR-140), Claude
writes a short explanation of what the run found and what to do next, in
English and Arabic, for the managers who read it. It adds no new provider
setup: it uses the organization's AI assistant connection (ADR-122).

- **When.**
  - Only when the assistant is switched on, which needs a stored key and a
    passed connection test. Otherwise nothing is sent and the run page says
    how to switch it on.
  - Right after the run is recorded, outside its transaction. A failure to
    explain (provider error, refusal, cut-off or unreadable reply) is
    stored on the run as the reason. It never fails the run and never
    retries silently.
  - People who may use the assistant (`assistant.use`) can ask again from
    the run page ("Explain this run" / "Explain again"), for a successful
    run they may see.
- **What is sent.**
  - Business data only: the agent kind and autonomy, the day checked, the
    currency, the run's counts and figures, each finding's severity, code,
    a fixed meaning and its parameters (branch, register and warehouse
    codes, SKUs, amounts), and up to 50 proposals with title and detail.
  - Every id field is dropped, as are links. No people, user ids or
    contact details.
  - The instructions say: use only the figures given, never invent or
    recalculate, worst first, at most 120 words per language, keep codes
    and Western digits, and treat the run data as data.
- **The request.**
  - One call with the organization's chosen model.
  - Medium effort; the model's adaptive thinking is left on.
  - Structured output: a JSON schema with `en` and `ar`, both required.
    The reply is checked again and refused unless both are non-empty text.
  - The instructions are cached (they are the same for every run).
  - Opus and Sonnet re-run a declined request on Anthropic's recommended
    fallback model, as the assistant does.
- **Data.** New `agent_runs` columns:
  - `explanation` JSONB `{ en, ar }`.
  - `explanation_model`, input and output tokens (metering).
  - `explanation_error`, `explained_at`.
  - A CHECK requires both languages as text, with the model and the time.
- **Where.** A "What this run means" card on the run page, in the reader's
  language, naming the model and asking the reader to check the figures
  below before acting.
- **Not yet.** Handling exceptions with Claude, acting within limits, more
  agents.

### ADR-142 AgaaS Phase 1: invoice matching, food safety and menu & margin agents — Accepted (built)

Decision (2026-11-24): three more agents on the ADR-140 foundations, with
the same identity, run log, schedule, module switch and Claude explanations
(ADR-141). All three only propose: nothing changes until a person approves,
and the approval runs through the existing service with the approver's own
permissions. "Prepare drafts" stays a replenishment-only autonomy level
(`AUTONOMY_FOR`); the new agents offer "propose" only.

- **Invoice matching agent** (runs as someone with `invoices.manage`).
  - Reads draft supplier invoices whose 3-way match (ADR-038) failed and
    whose differences nobody approved yet.
  - Finds: lines that do not match, with what was billed beyond the order
    and receipt; printed totals that do not add up; receipts older than a
    set number of days (default 14) not fully invoiced, per supplier.
  - Credit request: price above the order price, plus quantity beyond what
    was received at the invoiced price, before VAT. Lines billed below the
    order price are not netted off. Proposed only above a set minimum, and
    only when the printed total adds up (a keying error is fixed first).
  - Approving accepts the invoice's differences (the existing exception
    approval) with a note of the credit requested, so the invoice can be
    posted and the supplier's credit note recorded against it later. The
    person who entered the invoice still may not approve it. Nothing is sent
    to the supplier.
- **Food safety agent** (runs as someone with `foodsafety.view`), per branch
  it may see, or the chosen branches.
  - Finds: corrective actions past due; open HIGH and CRITICAL
    non-conformances; equipment past its calibration or maintenance date;
    available stock past its expiry date (urgent) or expiring within a set
    number of days (default 2); a 30-day compliance score (ADR-100) below a
    set level (default 80 %).
  - Proposes raising a non-conformance for expired stock still available
    (HIGH) and for equipment in service past its calibration date (MEDIUM).
    Approving raises it at the branch as the approver (`foodsafety.record`),
    with a fixed English title and description built from the codes.
- **Menu & margin agent** (runs as someone with `recipes.costs.view`).
  - Reads the food cost report (ADR-032): every active dish at today's cost,
    its price in effect and its target.
  - For a dish above its target it proposes the price that meets it: the
    suggested net price, grossed up by the dish's own entered-to-net ratio
    when prices include VAT, rounded up to 0.01. The proposal shows the food
    cost before and after.
  - Dishes with an incomplete cost are reported and never priced; dishes
    without a price or a target are reported.
  - Approving adds the price from a set number of days later (default 1)
    through the recipe price service (`recipes.manage`). Till prices on menu
    items are separate and not changed.
- **Proposals.**
  - New kinds CREDIT_REQUEST, RAISE_NC and PRICE_CHANGE; a CHECK lists the
    kinds the inbox can carry out. `agent_proposals.branch_id` scopes
    food safety proposals.
  - One open proposal per record (invoice, lot or equipment at a branch,
    dish): an unchanged one is kept, a changed one replaces it
    (SUPERSEDED), and nothing is proposed again for 30 days after an
    approval.
  - The inbox shows each person the proposals they could carry out by hand,
    and only they may decide them. Those people are notified of new
    proposals.
- **Not yet.** Acting within limits, recipe changes (substitutions) as
  margin proposals, exception handling with Claude.

### ADR-143 AgaaS: MCP server for customers' own agents — Accepted (built)

Decision (2026-11-24): customers' own AI agents and assistants (Claude and
other Model Context Protocol clients) reach the app through an MCP server,
with the same permissions, rules and audit as a person.

- **Transport.** `POST /api/mcp`, Streamable HTTP, stateless: one JSON-RPC
  message per request (batches accepted from older clients), a JSON reply,
  202 for notifications. No sessions and no server-sent stream, so GET and
  DELETE return 405. Protocol versions 2025-11-25, 2025-06-18 and 2025-03-26;
  an unknown `MCP-Protocol-Version` header gets 400. A browser `Origin`
  other than the site itself gets 403 (DNS rebinding). Bodies up to 1 MB.
  The protocol layer is a small hand-written module, tested on its own.
- **Who is calling.**
  - An API key (ADR-090) with an MCP scope: `mcp:read` (read tools) and
    `mcp:decide` (deciding agent proposals). The scopes grant no permission
    of their own.
  - The key acts as the person who created it, with that person's access
    resolved again on every request. Removed access, a removed membership
    or a revoked key stops it at once. MCP keys cannot be limited to a
    company. The API module switch (ADR-137) covers MCP too, and the agent
    tools need the Agents module.
  - Everything an MCP call changes is audited under the person with request
    id `mcp:<key id>`. The key's own rate limit applies.
- **Tools.**
  - The AI assistant's business read tools (ADR-122): sites, sales, stock,
    needs attention, demand forecast, reorder suggestions, branch P&L.
    Business fields only; each result names the app pages behind it.
  - `list_agent_runs`, `get_agent_run` (findings, counts, proposals, the
    Claude explanation) and `list_agent_proposals`, as the Agents pages
    show them to that person. No user ids are returned.
  - `decide_agent_proposal` (`mcp:decide`): approve or reject exactly as
    from the inbox (ADR-140, ADR-142), with the person's own permissions.
    Marked destructive, and the server instructions ask the client to
    confirm with the person before approving.
  - `tools/list` shows only the tools the key may call. Refusals come back
    as tool errors without internal details.
- **Where.** Settings → API shows the address and how to connect.
- **Not yet.** OAuth authorization for MCP clients (keys are bearer tokens
  for now), resources and prompts, more write tools, usage metering.

### ADR-144 OAuth sign-in for MCP apps — Accepted (built)

Decision (2026-11-24): MCP apps (for example a Claude connector) sign the
person in with their Food Ambassador account instead of a pasted API key,
following the MCP authorization specification. The app is both the
authorization server and the protected resource; API keys (ADR-143) keep
working beside it.

- **Discovery.**
  - `/.well-known/oauth-protected-resource` and
    `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728) name the MCP
    address and this server as its authorization server.
  - `/.well-known/oauth-authorization-server` (RFC 8414) lists the
    endpoints, PKCE S256 only, public clients only, and the scopes.
  - A 401 from `/api/mcp` carries
    `WWW-Authenticate: Bearer resource_metadata="…"` so a client can find
    the way to sign in.
- **Registration.** `POST /oauth/register` (RFC 7591, dynamic client
  registration): public clients (`token_endpoint_auth_method` "none")
  only, 1 to 10 redirect addresses, https or http on the loopback address,
  no fragment. 20 registrations per hour per address. Client ID metadata
  documents are not supported yet.
- **Consent.** `/oauth/authorize` (signed-in person; otherwise sign in
  first):
  - The app and the redirect address must be registered, or the person sees
    an error and is not sent anywhere.
  - Other errors go back to the app (`state` and `iss` included).
  - It requires PKCE S256 and `response_type=code`; a `resource`, when
    given, must be this server's MCP address.
  - The person chooses the organization (where they are an active member
    and the API module is on) and what the app may do: `mcp:read`, and
    `mcp:decide` when asked.
  - Allowing creates a grant (audited, `oauth_grant.created`) and a code.
- **Tokens.** `POST /oauth/token`:
  - Codes last 10 minutes and work once; a second use revokes the grant.
  - The code must come from the same client with the same redirect address
    and the matching PKCE verifier.
  - Access tokens last an hour, refresh tokens 30 days. Each refresh
    replaces the refresh token; a replaced one coming back revokes the whole
    grant.
  - `POST /oauth/revoke` (RFC 7009): a refresh token ends the grant, an
    access token ends itself.
  - Only SHA-256 hashes of codes and tokens are stored, and tokens are bound
    to the MCP address.
- **At the MCP server.** An access token acts as the grant's person with
  their access resolved on every request (ADR-143), within the granted
  scopes, while the grant, the organization and the API module are active.
  Request id `mcp-oauth:<grant id>`; 600 calls a minute per grant.
- **Connected apps.**
  - Each person sees and disconnects their own under Account → Security.
  - People who manage integrations see and disconnect everyone's under
    Settings → API.
  - Disconnecting revokes all of the grant's tokens at once (audited,
    `oauth_grant.revoked`).
- **Data.**
  - `oauth_clients` (not tenant data).
  - `oauth_grants`, `oauth_codes`, `oauth_tokens`: tenant-owned with
    row-level security.
  - CHECKs on scopes, token kind and redirect count.
- **Not yet.** Client ID metadata documents, signed (JWT) tokens, choosing
  narrower access (branches) at consent.

### ADR-145 AgaaS: agents act within limits — Accepted (built)

Decision (2026-11-25): an agent may carry out its own small, bounded
proposals: "act within limits", a third autonomy level after SUGGEST and
DRAFT (ADR-140). Acting means doing exactly what a person would do from the
inbox, as the agent's person with their access at that moment, under the
same services and approval chains.

- **Which agents, which limits.**
  - Replenishment: drafts orders as with DRAFT, then submits a draft order
    into the normal approval chain when its total, in the organization's
    currency, is within a per-order amount. Everything it carried out or
    scheduled in the last 24 hours also counts against a daily amount. Both
    amounts default to 0, so nothing is done alone until they are set.
  - Food safety: raises up to N non-conformances a run (default 3).
  - Menu & margin: sets a new price only when the rise is within a percent
    (default 5 %), for up to N dishes a run (default 3).
  - Invoice matching and daily close never act. Accepting supplier
    differences is a finance decision; the daily close only reads.
  - Anything outside the limits stays a proposal. An amount in another
    currency, or a missing figure, is never within a limit.
- **Hold, not undo.** Many actions cannot be reversed afterwards (recipe
  prices are append-only, an order goes to approvers). So an action within
  limits is SCHEDULED to happen after a hold: 4 hours by default, 24 for
  prices, 0 for at once.
  - During the hold, the people who could decide it are told
    (AGENT_ACTIONS). Any of them can stop it, which sends it back to the
    inbox as a proposal, or approve or reject it themselves.
  - A job every 5 minutes (`agents.act`) carries out the actions whose hold
    is over. Request id `agent-act:<proposal id>`; with no hold it is the
    run's `agent-run:<run id>`.
  - If the agent was switched off or set below "act", its person lost
    access, or the action fails, it goes back to people with the reason.
  - Carried-out proposals are marked "carried out by the agent" and audited
    as `agent.action_carried_out`. The schedule is audited as
    `agent.actions_scheduled`, a stop as `agent.action_stopped`.
- **Kill switch.** "Pause all agent actions" on the Agents page
  (settings managers). While paused, agents still propose but nothing is
  scheduled or carried out, and everything already scheduled goes back to
  the inbox. Audited as `agent.actions_paused` / `agent.actions_resumed`.
- **Data.**
  - `agents.autonomy` gains ACT.
  - `agent_proposals` gains status SCHEDULED, `scheduled_for` and
    `acted_by_agent`. CHECKs: scheduled has a time, only an approved
    proposal is the agent's doing, and decided means a decision time.
  - `organizations` gains `agent_actions_paused_at` and `_by_user_id`
    (CHECK: both or neither).
- **Not yet.** Per-branch or per-supplier limits (per supplier built in
  ADR-171, per warehouse in ADR-174), acting on credit requests, limits
  learnt from approval history (suggested, not applied, in ADR-176).

### ADR-146 AgaaS: usage metering, limits and the monthly statement — Accepted (built)

Decision (2026-11-25): the app counts what each organization uses of the
agent and AI features, lets the organization cap it, and gives a monthly
statement to bill from. It does not price anything: plans and prices are
agreed outside the app, and no price is invented in it.

- **What is counted** (`usage_daily`: organization, day in its own time
  zone, metric, dimension, quantity):
  - `agent.runs`: successful runs, by agent kind.
  - `agent.actions`: proposals agents carried out themselves (ADR-145), by
    kind.
  - `agent.approvals`: proposals people approved, by kind.
  - `ai.input_tokens` and `ai.output_tokens`: Claude tokens for the
    assistant and run explanations, by the model that served them.
  - `mcp.calls`: MCP tool calls, by tool (ADR-143).
  - Counting is an upsert after the work; it never fails the work it
    counts. A CHECK lists the metrics, and quantities are never negative.
- **Limits** (`organizations.usage_limits`, set by settings managers, empty
  for none):
  - Agent actions a month: past it, agents only propose. Already scheduled
    actions go back to people, and new ones are not scheduled beyond what
    is left.
  - AI tokens a month (input and output together): past it, the assistant
    refuses questions (USAGE_LIMIT_REACHED) and explanations are not
    written; the run says why.
  - MCP calls a day: past it, tool calls return a tool error.
  - Months and days follow the organization's calendar.
- **Settings → Usage & limits.**
  - Each limit, what is used against it in the current period, and the
    share.
  - Any month's usage by metric and dimension.
  - The statement as CSV or Excel: one line per day, metric and dimension.
- **Not yet.** Plans and prices, invoices and payment collection, a
  platform-operator console across organizations, warnings before a limit
  is reached.

### ADR-147 AgaaS: plans and prices from the platform operator, statements, limit warnings — Accepted (built)

Decision (2026-11-25): turn metered usage (ADR-146) into monthly statements
on plans the platform operator defines. No price is set or suggested by the
app: every fee, included quantity and unit price is entered by the
operator.

- **Platform operator.**
  - A signed-in person whose email is in `PLATFORM_ADMIN_EMAILS`
    (environment, comma-separated) and who has two-factor sign-in on.
  - Without two-factor sign-in, `/platform` says to turn it on; anyone else
    gets "not found".
  - Operator functions take the checked operator as an argument, so none
    can be called without the check.
  - Each operator action is logged with the operator's id.
- **Plans** (`billing_plans`, not tenant data):
  - A code, name, currency and monthly fee.
  - Per metered item: the quantity included, a price, and the units it is
    per (1, 1 000 or 1 000 000; tokens are usually priced per million).
  - Saving the same code changes the plan; drafts follow the change,
    issued statements do not.
  - A plan in use cannot be archived.
- **Assignment.** `organizations.billing_plan_id` and `billing_plan_since`
  (CHECK both or neither), set by the operator.
- **Statements** (`billing_statements`, one per organization and month):
  - Drafts are made by the operator, and automatically on the 1st for the
    month just ended (`billing.statements` job).
  - The lines are the fee, then each metered item: used, included, charged
    beyond that, price and amount, rounded to the cent per line. Items the
    plan does not price are listed as used, with nothing charged.
  - The plan is copied into the statement. Issuing (by the operator) fixes
    it; a database trigger refuses any change to an issued statement.
  - The organization's settings managers see their plan and statements
    under Settings → Usage & limits (read-only; row-level security).
- **Limit warnings.** An hourly job (`usage.warn`) tells settings managers
  once per period when a limit passes 80 % (USAGE_LIMIT_NEAR) and when it
  is reached (USAGE_LIMIT_REACHED).
- **Not yet.** Taxes on statements and payments (built in ADR-166),
  payment collection by a provider, credit notes on issued statements,
  plan changes in the middle of a month (the plan at statement time
  applies to the whole month).

### ADR-148 AgaaS: Claude investigates agent findings — Accepted (built)

Decision (2026-11-25): from any finding on an agent run, a person can ask
Claude to investigate. Claude reads more through read-only tools, as that
person, and writes what it found, the likely causes and a draft next step,
in English and Arabic. It changes nothing and sends nothing.

- **Who and when.**
  - People who may use the assistant (`assistant.use`), on successful runs
    they may see. Someone who cannot see the run gets "not found".
  - The assistant must be switched on (ADR-122). The organization's monthly
    AI token limit applies (ADR-146), and tokens are counted.
  - Each finding can be investigated again; the latest is shown.
- **Tools** (all read only, business fields only, the person's access):
  - The assistant's business tools (ADR-122).
  - Dish costs from the food consultant (ADR-131).
  - `invoice_detail`: an invoice by number, with each line against order
    and receipt.
  - `supplier_price_history`: a product's price on recent receipts, within
    the person's purchasing scope.
- **The request.**
  - The finding goes as data (codes, figures, no record ids or people),
    with the same stable, cached instructions for every finding: no
    invented figures or causes, say what to check when the data cannot
    settle it.
  - Up to the assistant's tool-round limit; medium effort; refusal fallback
    on Opus and Sonnet.
  - The answer is structured JSON:
    - a summary, in English and Arabic;
    - likely causes, in English and Arabic;
    - one next step — MESSAGE (a draft to send), CHECK (what to look at)
      or CHANGE (a change to consider) — with a title and body in both
      languages.
- **Data.** `agent_investigations`:
  - run, finding index and code, who asked;
  - status OK / FAILED (CHECK: a result exactly when OK), or the reason it
    failed;
  - model, tokens, and the tools called.
  - Row-level security; insert and read only.
- **Where.** Under each finding on the run page, in the reader's language,
  naming the model and the tools it read.
- **Not yet.** Investigating automatically on critical findings, turning a
  drafted change into a proposal, sending a drafted message.

### ADR-149 AgaaS: agents investigate their critical findings; follow-ups — Accepted (built)

Decision (2026-11-25): an agent can ask Claude to investigate its own
critical findings after each run (ADR-148), and any investigation's next
step can become a follow-up in the inbox.

- **Automatic investigations.**
  - A setting on every agent, off by default: "Investigate critical
    findings automatically".
  - After a successful run, Claude investigates up to three CRITICAL
    findings, in order. It runs as the agent's person, so that person must
    be allowed to use the assistant; otherwise nothing happens.
  - It needs the assistant switched on, and it stops at the monthly AI
    limit. It never fails the run.
  - Stored like any investigation with `automatic` set, and shown with an
    "Automatic" mark.
- **Follow-ups.**
  - From an investigation with a result, a person who may use the
    assistant and see the run can add its next step to the inbox.
  - It becomes a FOLLOW_UP proposal: one per investigation, carrying the
    next step in both languages and the agent's kind.
  - It is decided by whoever could do that agent's work, or a settings
    manager. Accepting records who took it on; rejecting closes it. The app
    changes and sends nothing either way.
  - Follow-ups are never carried out by agents (ADR-145) and count as
    approvals in metering (ADR-146).
- **Data.** `agent_investigations.automatic`; the proposal-kind CHECK gains
  FOLLOW_UP.

### ADR-150 AgaaS: agent performance from the records — Accepted (built)

Decision (2026-11-25): a Performance page in the Agents section shows, for
each agent the person may see and for the last six months (in the
organization's calendar), what happened.

- **Counted, never estimated:**
  - runs (and failed ones);
  - findings by severity;
  - proposals made;
  - approved by a person;
  - rejected;
  - superseded;
  - still open or scheduled;
  - carried out by the agent;
  - stopped during a hold;
  - follow-ups taken on;
  - the median hours from proposal to a person's decision;
  - AI tokens for explanations and investigations.
    There is no "time saved" or money figure.
- **Approval rate.** Approved ÷ (approved + rejected) by people. Follow-ups
  and the agent's own actions are not counted.
- **Readiness hint** (a hint, not a switch):
  - READY: at least 20 decided proposals, 90 % or more approved and none
    rejected this month;
  - TOO_FEW: fewer decisions than that;
  - MIXED: otherwise.
    It helps decide when to let an agent act within limits (ADR-145).
- **Sources.** `agent_runs` (status, findings, explanation tokens),
  `agent_proposals` (status, `acted_by_agent`, decision times),
  `audit_events` (`agent.action_stopped`), and `agent_investigations`
  (tokens), all filtered by organization.
- **Not yet.** Charts (built in ADR-175), comparing branches, exporting the
  figures (built in ADR-170).

### ADR-151 AgaaS: trust from performance — Accepted (built)

Decision (2026-11-25): on the Performance page, a settings manager can let
an agent act within limits, or take it back to proposing, next to its
record.

- **Offered only where acting is offered** (ADR-145): replenishment, food
  safety, and menu & margin. The agent must be switched on.
- **The record guides; it does not decide.** If the readiness hint is READY,
  one click lets it act. If not (MIXED or TOO_FEW), the owner must tick
  "I have read this agent's record" first. The service refuses without it
  (`AGENT_RECORD_NOT_READY`).
- **Access.** Whoever lets it act lends it their access, as when saving its
  settings (ADR-140). They must be able to do its work themselves.
- **Taking it back** sets the highest proposing level the agent offers:
  drafts for replenishment, suggestions for the others. Actions it already
  scheduled go back to the inbox when they fall due (ADR-145).
- **Stale pages.** The page sends the step it showed (raise or lower). If
  the agent changed meanwhile, the request is refused (`AGENT_TRUST_CHANGED`).
- **Audit.** `agent.trust_raised` and `agent.trust_lowered` record:
  - from and to;
  - the readiness, approval rate and number of decisions at that moment;
  - whether the record was confirmed as read.
- **Limits** (amounts, actions per run, hold hours) stay in the agent's
  settings.
- **Not yet.** Raising or lowering automatically from the record.

### ADR-152 AgaaS: rejection reasons — Accepted (built)

Decision (2026-11-25): a person who rejects an agent proposal says why, from
a fixed list, so owners see what holds an agent back before letting it act
(ADR-151).

- **Reasons:**
  - not needed;
  - already done;
  - wrong amount (quantity, price or value);
  - based on wrong data;
  - bad timing;
  - other, which needs a note.
- **Required** for every rejection by a person, in the Agents inbox and in
  the MCP `decide_agent_proposal` tool (`reason`). Approving takes none.
  Stopping a scheduled action is not a rejection.
- **Stored** in `agent_proposals.rejection_reason`. A CHECK keeps it to the
  list and to rejected proposals. The reason is also in the
  `agent.proposal_rejected` audit event, and the MCP proposal list returns it.
- **Performance page.** It shows, per agent, its rejected proposals over the
  same six months by reason: most frequent first, ties in list order.
  Rejections from before this change count as "no reason recorded".
- **Not yet.** Per-reason trends by month (built in ADR-172), and reasons
  feeding the agents' own rules.

### ADR-153 AgaaS: weekly agent digest — Accepted (built)

Decision (2026-11-25): every Monday from 06:00 in the organization's time
zone, a job (`agents.digest`) sends each member who may see agents one
in-app notification (`AGENT_WEEKLY_DIGEST`) about the Monday-to-Sunday week
before.

- **What it says**, counted from records for the agents that person may see:
  - runs (and failed runs);
  - critical findings;
  - proposals made;
  - decided during the week: approved by people, rejected, and done by the
    agents themselves within limits;
  - the open proposals waiting for that person now, as in their inbox.
- **When nothing is sent:** the agents module is off, no agent was ever
  set up, the person sees no agent, or every figure is zero.
- **Once per week and person** (dedupe key `agent-digest:<week start>`).
  The link opens the Weekly page for that week (ADR-158).
- **Opting out.** Each person can switch it off under notification
  preferences ("Weekly agent summary").
- **Not sent by email or chat:** no provider is chosen yet (decision D2).
- **Not yet.** A digest page with per-agent detail (built as the Weekly
  page, ADR-158), or a choice of day (built in ADR-173).

### ADR-154 AgaaS: performance and trust on MCP — Accepted (built)

Decision (2026-11-25): the MCP server (ADR-143) offers an agent's record and
the trust step, so customers' own agents work with the same facts as the
Performance page.

- **`get_agent_performance`** (`mcp:read`), for the agents the key's person
  may see, up to 12 months:
  - the monthly figures and totals (ADR-150);
  - the approval rate and readiness hint;
  - the rejection reasons (ADR-152).

  For settings managers it also returns the agent's autonomy and the next
  step (RAISE, with whether the record must be confirmed, or LOWER, or
  NONE).

- **`change_agent_trust`** (`mcp:decide`) raises or lowers an agent through
  the same service as the page (ADR-151), with the same rules:
  - settings managers only;
  - the agent must be switched on;
  - `recordRead` is required unless the record is READY.

  The tool description tells the calling agent to show the person the
  record and set `recordRead` only after they confirm reading it. The audit
  event carries the MCP request id.

- **The decide scope** now says it also lets agents act or takes them back,
  for keys and OAuth consent alike.
- **Not yet.** Changing an agent's limits or settings over MCP.

### ADR-155 AgaaS: rejection reasons pause repeat proposals — Accepted (built)

Decision (2026-11-25): an agent learns from the reasons people give
(ADR-152). It does not keep proposing what people said they do not want.

- **Rule.** People may reject the agent's proposal for the same record twice
  within 30 days as "not needed" or "already done". The record is:
  - the dish for a price change;
  - the invoice for a credit request;
  - the subject at the branch for a non-conformance.

  The agent then does not propose that record again for 30 days from the
  second rejection. Other reasons do not count.

- **Shown.** The run gets an INFO finding, `PAUSED_BY_REJECTIONS`, with how
  many proposals it held back. It links to the rejected proposals in the
  inbox.
- **Lifting.** Anyone who could decide the proposal can choose "Allow
  proposing this again" on a pausing rejection. This stamps
  `pause_lifted_at` on the record's pausing rejections, so they stop
  counting. It is audited as `agent.pause_lifted`. A CHECK keeps
  `pause_lifted_at` to rejected proposals.
- **Not covered.** Replenishment suggestions and draft orders, which bundle
  many items per warehouse. They are not paused per item yet. See ADR-156
  for suggestions.

### ADR-156 AgaaS: drop products from order suggestions — Accepted (built)

Decision (2026-11-25): in the Agents inbox, a person can take one product
out of the replenishment agent's order suggestion (REORDER) with a reason,
and approve the rest.

- **Who.** Someone who can order for the suggestion's warehouse
  (`purchasing.manage` at that branch or warehouse).
- **Rules:**
  - the same reasons as rejections (ADR-152), and OTHER needs a note;
  - the last line cannot be dropped, so the suggestion is rejected instead.

  Dropping updates the suggestion: its lines, the reorder rules it will
  order and its total. Approving then orders only what is left.

- **Recorded** in `agent_line_drops`:
  - agent, proposal, warehouse, product and SKU;
  - reason and note;
  - who dropped it and when;
  - `pause_lifted_at`.

  The table has RLS, and CHECKs on the reason and on the note for OTHER.
  Each drop is audited as `agent.line_dropped`.

- **Pause per product and warehouse.** The ADR-155 rule applies here too:
  two "not needed" or "already done" drops within 30 days leave the product
  out of that warehouse's suggestions and drafts for 30 days. The run gets
  an INFO finding, `PAUSED_LINES`, with the count.
- **Lifting.** The inbox lists "Products the agent stopped proposing", with
  the date each pause ends, for people who can order there. "Allow proposing
  this again" lifts the pause (audited as `agent.line_pause_lifted`).
- **Not covered.** Lines of draft purchase orders the agent prepared; those
  are edited on the order itself.

### ADR-157 AgaaS: weekdays per agent — Accepted (built)

Decision (2026-11-25): besides the hour, each agent's settings choose the
weekdays it runs on, for example replenishment Sunday to Thursday only.

- Stored as `agents.run_days`, ISO weekdays 1 (Monday) to 7 (Sunday), all
  seven by default. A CHECK keeps at least one day and valid numbers only.
  The service sorts the days and removes repeats.
- The scheduler starts an agent only on its weekdays, in the organization's
  time zone, from its hour. "Run now" still works on any day.
- The daily close catches up on skipped days on its next run (ADR-159).
- Audited with the other settings (`agent.updated`).

### ADR-158 AgaaS: the Weekly page — Accepted (built)

Decision (2026-11-25): Agents → Weekly shows one Monday-to-Sunday week of
agent work. It opens on the last full week, the same one as the Monday
summary (ADR-153). People can step back week by week, but never into a
future week.

- **Per agent the person may see,** the digest figures:
  - runs and failed runs;
  - critical findings;
  - proposals made;
  - approved, rejected, and done by the agent.

  Runs and proposals count by the day they started. Decisions count by the
  day they were taken.

- **The week's runs** link to each run page, with counts of findings and
  proposals. **The proposals made** show their status and link to the inbox
  list for that status. Each list shows up to 200.
- **The Monday notification** now opens this page for its week
  (`/agents/week?week=<Monday>`).
- **One query** gives the page and the digest the same figures, so they
  always agree.

### ADR-159 AgaaS: the daily close catches up — Accepted (built)

Decision (2026-11-26): a scheduled daily close checks every day since the
last day it checked successfully, not only yesterday. This covers days
after skipped weekdays (ADR-157), missed runs and failed runs.

- **Order.** One run per day, oldest first, each with its own business date,
  findings and notification.
- **Limits.** It goes back at most 7 days and skips days already checked.
  With no earlier check, it checks yesterday only.
- **Manual runs.** "Run now" still checks yesterday (or the date asked).
- **Pure rule.** `daysToCheck` holds the rule. The job handler `agents.run`
  calls `runScheduledAgent`, which runs the other agents once as before.

### ADR-160 AgaaS: agent settings over MCP — Accepted (built)

Decision (2026-11-26): a settings manager's own agent can read and change
the agents' settings over MCP (ADR-143). It goes through the same service
as the Agents page.

- **`get_agent_settings`** (`mcp:read`) returns, per agent:
  - on or off;
  - autonomy, and which levels the agent offers;
  - run hour and weekdays (ADR-157);
  - its own settings: thresholds, the limits it acts within (ADR-145), and
    whether Claude investigates critical findings.

  Warehouses and branches are given by code, never by record id.

- **`update_agent_settings`** (`mcp:decide`) changes only what it is given;
  the rest stays as it is. The merged settings are then saved through
  `updateAgent`, the same as the page:
  - settings managers only;
  - the same validation;
  - saving it switched on lends it the key person's access;
  - audited as `agent.updated`, with the MCP request id.

  It refuses unknown setting names, unknown codes and record ids.

- **Raising trust** is better done with `change_agent_trust` (ADR-154),
  which reads the agent's record first. The tool description says so.

### ADR-161 AgaaS: paused items over MCP — Accepted (built)

Decision (2026-11-26): customers' own agents can see what the agents stopped
proposing after repeated rejections, and lift a pause, with the same rules
as the inbox.

- **`list_paused_items`** (`mcp:read`) returns, for the records the key's
  person could decide:
  - paused proposals (ADR-155): dish prices, credit requests and
    non-conformances, each with the latest rejected proposal and the date
    the pause ends;
  - paused products (ADR-156), by warehouse code and SKU, with the end date.
- **`lift_pause`** (`mcp:decide`) takes either that proposal id, or a
  warehouse code and SKU. It goes through the same services as "Allow
  proposing this again", with the same permission and audit.
- **`pausedProposals`** is the new service behind the list. It groups the
  pausing rejections per record, applies the ADR-155 rule, and keeps only
  records the person may decide.

### ADR-162 AgaaS: dropping suggestion lines over MCP — Accepted (built)

Decision (2026-11-26): `drop_suggestion_line` (`mcp:decide`) takes one
product, by SKU, out of an open replenishment order suggestion, with a
reason. It goes through the same service as the inbox (ADR-156):

- only someone who can order for the warehouse;
- the reasons of ADR-152, and OTHER needs a note;
- never the last line;
- the suggestion's lines, rules and total are updated;
- repeated "not needed" or "already done" drops pause the product;
- audited as `agent.line_dropped`, with the MCP request id.

With this, every action in the Agents inbox is also available over MCP:

- decide;
- reject with a reason;
- drop a line;
- lift a pause.

### ADR-163 AgaaS: Run now, stopping actions and the kill switch over MCP — Accepted (built)

Decision (2026-11-29): the controls on the Agents page that act on agents,
not on a single proposal, are also available over MCP. Each tool goes
through the same service as the page, with the same permission and audit
(with the MCP request id):

- **`run_agent_now`** (`mcp:decide`, settings managers): runs one agent as
  Run now does (ADR-140) — as the agent's person when it is on, otherwise
  as the key's person — and returns the run as `get_agent_run` does. It is
  counted as an agent run in usage (ADR-146).
- **`stop_agent_action`** (`mcp:decide`): stops one action an agent
  scheduled (ADR-145) and returns it to the inbox as an open proposal, for
  anyone who could decide it.
- **`pause_agent_actions`** (`mcp:decide`, settings managers): the kill
  switch. Pausing returns every scheduled action to the inbox and says how
  many; resuming reschedules nothing. The tool tells the outside agent to
  pause at once when asked and to confirm before resuming.
- **`list_agent_proposals`** now also returns when each scheduled action
  will be carried out (`scheduledFor`) and whether actions are paused
  (`actionsPausedAt`), so an outside agent can see what is about to happen.

Not over MCP yet: investigating a finding, turning an investigation into
a follow-up, and explaining a run again, which call Claude and need their
own metering decision (made in ADR-164).

### ADR-164 AgaaS: investigations, follow-ups and explanations over MCP — Accepted (built)

Decision (2026-11-29): the run page's Claude features are also available
over MCP, through the same services, permissions and audit. The metering
decision left open in ADR-163:

- **Same metering as the page.** Claude's tokens are counted as AI tokens
  (ADR-146) and the organization's monthly AI limit stops them; the call is
  also counted as an MCP call. No separate MCP allowance: the organization
  pays for tokens however they are asked for.
- **`mcp:decide`, not `mcp:read`.** They spend the organization's tokens
  and write records, so a read-only key cannot call them.
- **No repeat by accident.** An outside agent may loop where a person would
  not click twice, so `investigate_agent_finding` returns the finding's
  latest successful investigation (`reused: true`) without calling Claude,
  unless `again` is set.

The tools:

- **`investigate_agent_finding`**: a finding by its index in the run
  (ADR-148), for someone who may use the assistant, with the assistant on.
- **`follow_up_from_investigation`**: the investigation's next step into
  the inbox as a FOLLOW_UP (ADR-149); the same investigation gives the same
  follow-up.
- **`explain_agent_run`**: writes the run's explanation again (ADR-141);
  when it could not, it says why.
- **`get_agent_run`** and **`run_agent_now`** now return each finding's
  index and its latest investigation, as the run page shows them.

With this, every action on the Agents pages is available over MCP.

### ADR-165 AgaaS: recipe-change proposals from the menu & margin agent — Accepted (built)

Decision (2026-11-29): for a dish above its food cost target, the menu &
margin agent also proposes a recipe change: swapping one ingredient for a
cheaper product of the **same generic library food** (ADR-136). This was
left for later in ADR-142.

- **Where substitutes come from.** Only the organization's own records,
  never a guess: another active product linked to the same library food,
  so the same food with the same nutrient profile, from another brand or
  supplier. No other kind of swap is proposed.
- **When it is proposed.** All of these must hold:
  - every allergen statement (ADR-040) is the same as the product it
    replaces, with no statement counting as UNKNOWN, so the dish's
    allergen label cannot change;
  - each of the dish's lines with the product converts into the
    substitute's base unit;
  - the substitute has a cost (the same sources and policy as the food
    cost report), and the lines cost less with it at the same quantity.
  - Of those, the swap that saves the most for the dish is proposed. Only
    the dish's own lines are looked at, not those inside sub-recipes.
  - A cheaper product that was held back only because its allergens
    differ is reported (INFO `SUBSTITUTE_ALLERGENS_DIFFER`).
  - A dish with an open draft is not proposed (summary `draftsOpen`),
    because the swap could not be drafted.
- **The proposal** (`RECIPE_CHANGE`, one open per dish, beside the
  `PRICE_CHANGE` for the same dish): the products swapped, the number of
  lines, the cost per portion and the food cost before and after, and the
  target. Rejection reasons and pauses work as for other proposals
  (ADR-152, ADR-155).
- **Approving** makes a new draft of the recipe with the swap, through
  bulk ingredient replacement (ADR-032) with the approver's
  `recipes.manage`. The active recipe does not change: a person checks the
  draft and activates it on the recipe page. If the dish has a draft by
  then, or no longer uses the product, the approval is refused and the
  proposal stays open. It is not proposed again for 30 days after approval.
- **Never acted on by the agent.** A recipe change affects taste, prep and
  labels, so it is never carried out within limits (ADR-145); only price
  rises are.
- **Switch.** On by default in the agent's settings ("Propose cheaper
  ingredients"); it can be switched off.
- **Schema.** `RECIPE_CHANGE` added to the proposal kind check (migration
  `20270211090000_recipe_change_proposals`).

### ADR-166 AgaaS: tax and payments on statements — Accepted (built)

Decision (2026-11-29): statements (ADR-147) carry the tax the platform
operator enters, and the operator records the payments received against
issued statements. No payment provider is chosen and no tax rule is
preset: like prices, both come from the operator.

- **Tax, per organization.**
  - The operator enters a label, as it should read on the statement (for
    example "VAT 15%"), and a percent from 0 to 100. Both empty means no
    tax. Nothing is preset or guessed from the organization's country,
    because the platform's own tax position (registration, reverse charge,
    exports) is the operator's to decide.
  - When a draft is made, the tax is copied into it: subtotal (the lines),
    tax on the subtotal rounded half up to the cent, total. Drafts follow a
    change when refreshed; issued statements keep theirs.
  - Statements made before this have no tax; their subtotal is their total.
- **Issuing** can set a due date, on or after the organization's today.
- **Payments.**
  - Recorded by the operator against an issued statement only: amount (up
    to what is still due), date paid (not after the organization's today),
    method (bank transfer, card, cash, other) and a reference.
  - A payment recorded by mistake is voided with a reason, once; it stays
    on record and stops counting. Payments are never removed or changed
    otherwise (database trigger).
  - From the payments not voided: paid, still due, and PAID / PART_PAID /
    UNPAID; overdue when not paid after the due date.
- **Who sees what.** The operator console shows the tax per organization,
  the tax line, payments and status. The organization's settings managers
  see the subtotal, tax, total, payment status, balance, due date and the
  payments (not who recorded them) under Settings → Usage & limits.
- **Not yet.** Collecting payment through a provider (card or online;
  decided 2026-11-29 to stay manual for now), a tax invoice with the
  platform's seller details (built in ADR-169), payment reminders (built
  in ADR-167), credit notes on issued statements (built in ADR-168).

### ADR-167 AgaaS: statement notifications and overdue reminders — Accepted (built)

Decision (2026-11-29): the organization's settings managers are told about
their statements in the app, through the notification service (ADR-087),
with a link to Settings → Usage & limits. Each can be switched off per
person like other notifications.

- **STATEMENT_ISSUED** when the operator issues a statement: the month,
  the total and the due date, if any.
- **STATEMENT_PAYMENT** when the operator records a payment, or voids one:
  the amount and what is still due.
- **STATEMENT_OVERDUE** for an issued statement unpaid after its due date:
  the day after it passes, then once a week (one notification per week
  overdue, through the dedupe key) until it is paid. An hourly job
  (`billing.overdue`) checks, in each organization's time zone.
- A notification that fails is logged and never undoes the operator's
  action. Nothing is sent outside the app (no email provider yet, Q-10).

### ADR-168 AgaaS: credit notes on issued statements — Accepted (built)

Decision (2026-11-29): an issued statement stays fixed (ADR-147); to
reduce what an organization owes, the platform operator gives a credit
note against it.

- **Amount and reason.** Tax included, at the statement's own tax percent;
  the tax part (amount × p ÷ (100 + p), rounded half up to the cent) is
  kept with it. A reason is required.
- **Never more than is still due** (total − credit notes − payments not
  voided). So there are no refunds and no credit balances: a statement
  already paid in full cannot be credited. Refunds wait for payment
  collection through a provider.
- **Numbering.** CN-YYYY-NNNN across the platform, one after another
  within the year (serialized with a lock).
- **Fixed.** Given only on an issued statement and never changed or
  removed (database trigger). Written by the platform; row-level security,
  the organization reads its own.
- **Effect.** The balance goes down by the credit. A statement cleared by
  credit notes alone is CREDITED; with any payment, PAID. Overdue
  reminders (ADR-167) stop when nothing is due.
- **Who sees what.** The operator console lists the credit notes with who
  gave them. Settings managers see the number, amount, tax part and reason
  under Settings → Usage & limits, and are notified (STATEMENT_CREDIT).

### ADR-169 AgaaS: statements issued as invoices with the platform's seller details — Accepted (built)

Decision (2026-11-29, with the product owner): an issued statement is the
platform's invoice to the organization, as a numbered PDF with the
platform's own seller details. The platform's invoices are not cleared or
reported to ZATCA. Payments stay recorded by the operator (no provider for
now).

- **Seller details** (`platform_billing_profile`, one row, platform only):
  legal name (required), address lines, VAT and CR numbers, entered by the
  operator on /platform. Issuing needs them.
- **On issue** the statement gets:
  - an invoice number INV-YYYY-NNNNN, one after another within the year
    across the platform (serialized with a lock);
  - the seller details as they are then, and the organization as buyer —
    its default company's e-invoicing seller name, national address, VAT
    and CR numbers (ADR-082/085) when set, else its name.
  - Both are copied, so later changes do not alter an issued invoice. A
    CHECK keeps number, seller and buyer together, and only on issued
    statements. Statements issued before this have no number and no PDF.
- **The PDF** (ADR-089 layout, user's language): "Tax invoice" when the
  seller has a VAT number and the statement carries tax, else "Invoice";
  date, period, due date, plan, currency; the fee and usage lines; net,
  the tax by its label, total; and the numbers of credit notes on it.
- **Credit notes** (ADR-168) get their own PDF: number, date, the invoice
  it is against, the reason, net, tax and total, with the same seller and
  buyer.
- **Who.** The operator from /platform; the organization's settings
  managers from Settings → Usage & limits (their own only).

### ADR-170 AgaaS: agent performance as CSV and Excel — Accepted (built)

Decision (2026-11-29): the Performance page's figures (ADR-150) can be
downloaded, for people's own reports and for comparing with other data.

- One row per agent the person may see and month (up to 12 months, 12 by
  default, `?months=`): runs, failed runs, findings by severity,
  proposals, approved, rejected, approval percent (approved ÷ decided by
  people; empty when none), superseded, open, carried out by the agent,
  stopped, follow-ups taken, median hours to a decision, AI tokens.
- The same service as the page, so the same rule on who may see which
  agent; machine-readable English column names like other exports.
- Excel is made from the same rows (`?format=xlsx`, ADR-089).
- The approval percent is one shared rule for the page, the readiness hint
  and the export.

### ADR-171 AgaaS: per-supplier limits for the replenishment agent — Accepted (built)

Decision (2026-11-29): a settings manager can give a supplier its own
per-order amount for the replenishment agent acting within limits
(ADR-145), for example a higher one for a trusted staple supplier, or 0 so
a supplier's orders always wait for a person.

- **Setting** `supplierLimits`: up to 100 suppliers, each once, with a
  per-order amount in the organization's currency. It replaces
  `maxOrderAmount` for that supplier's draft orders; suppliers not listed
  use `maxOrderAmount`. The daily amount (`maxDailyAmount`) still applies
  to everything together, and nothing in another currency is ever within a
  limit.
- **The proposal** now carries the supplier's id, so the limit is matched
  to the supplier. Draft orders proposed before this use the general
  amount.
- **Where.** The Agents page lists, under the limits, each supplier with
  products set up (up to 100) with an amount field; empty uses the general
  amount. Over MCP (ADR-160) the setting reads and takes supplier codes:
  `supplierLimits: [{ supplier: "MILLS", maxOrderAmount: "300" }]`.
- Same audit and "whoever saves it lends their access" rule as the other
  settings.

### ADR-172 AgaaS: rejection reasons month by month — Accepted (built)

Decision (2026-11-29): besides the top reasons over the whole period
(ADR-152), the Performance page shows, per agent, how many of its
proposals were rejected for each reason in each month, so a change in why
people say no is visible (for example "wrong amount" falling after a
setting was fixed).

- Counted from the same rejected proposals as the totals (by the month the
  proposal was made, in the organization's time zone), with the same
  ranking; reasons with no rejection in the period are not listed.
- On the page under "Reasons month by month"; over MCP in
  `get_agent_performance` as `reasonsByMonth`, oldest month first.

### ADR-173 AgaaS: the agents' week starts on the organization's day — Accepted (built)

Decision (2026-11-29): the agents' week is no longer always Monday to
Sunday. In Saudi Arabia and much of the GCC the working week starts on
Sunday, so a settings manager chooses the first day: Monday (the default),
Saturday or Sunday.

- **Stored** as `organizations.agent_week_start` (ISO weekday 1, 6 or 7;
  CHECK), set on the Agents page; audited (`agent.week_start_set`).
- **The weekly digest** (ADR-153) goes out from 06:00 on that day, about
  the seven days that ended the day before; the dedupe key and the link
  use that week's first day.
- **The Weekly page** (ADR-158) shows the organization's weeks: the week a
  date falls in starts on the chosen day; the default is the last full
  week.
- Changing the day takes effect from the next digest; weeks already sent
  are not resent.

### ADR-174 AgaaS: per-warehouse caps for the replenishment agent — Accepted (built)

Decision (2026-11-29): besides per-supplier amounts (ADR-171), a settings
manager can cap what the replenishment agent submits by itself for one
warehouse — for example a small branch store, or 0 so a warehouse's orders
always wait for a person.

- **Setting** `warehouseLimits`: up to 200 warehouses, each once, with a
  per-order cap in the organization's currency.
- **A cap, not a replacement.** An order must be within the supplier's
  amount (or `maxOrderAmount`) and within its warehouse's cap, so the lower
  applies; the daily amount still covers everything together. Warehouses
  not listed have no cap of their own.
- The proposal's warehouse decides (proposals already carry it).
- **Where.** On the Agents page under the limits, each warehouse with
  reorder rules has a field (empty for none). Over MCP (ADR-160) by
  warehouse code: `warehouseLimits: [{ warehouse: "MAIN", maxOrderAmount: "500" }]`.

### ADR-175 AgaaS: a decisions chart per agent on the Performance page — Accepted (built)

Decision (2026-11-29): above each agent's monthly table, a chart shows
what happened to its proposals each month: approved by people, rejected,
and carried out by the agent itself, as stacked bars with the month's
total on top. Trust grows when the bars shift from people approving to the
agent acting with few rejections.

- Server-rendered SVG, no chart library or script (like the dashboard's
  sales chart); months left to right in both languages; hovering a month
  names its figures; the table below gives the same numbers as text.
- Colours are the first three slots of a categorical palette checked with
  the data-visualization validator for colour-blind separation, in light
  and dark (the dark steps are their own). They are app tokens
  `--series-1..3`, so other charts reuse them in the same order. Two light
  steps are below 3:1 against the surface, which the legend and the table
  cover.
- No chart when the agent has no decisions in the period.

### ADR-176 AgaaS: limits suggested from approval history — Accepted (built)

Decision (2026-11-29, with the product owner: suggest only, never apply
alone): the app works out a limit from what people decided and shows it to
settings managers, who accept it or not.

- **Which limits.** The replenishment agent's per-order amount
  (`maxOrderAmount`, from purchase-order proposals in the organization's
  currency) and the menu & margin agent's price-rise percent
  (`maxIncreasePercent`, from price proposals). Food safety's count per
  run is not learnt.
- **The rule** (pure, `limit-rules.ts`), over proposals people decided in
  the last 90 days (approvals by the agent itself do not count):
  - the highest value they approved that is below the lowest value they
    rejected as "wrong amount";
  - rejections for other reasons (not needed, already done, timing…) say
    nothing about size and are ignored;
  - no suggestion with fewer than 10 approvals, when nothing approved is
    below that rejection, or when it equals the current setting.
  - Amounts are rounded down to the cent, percents to one decimal.
- **Where.** On the Performance page under each agent (settings managers):
  the suggestion, the current value and the figures behind it, with "Use
  this limit". Over MCP, `get_agent_performance` returns `limitSuggestion`;
  an outside agent saves it with `update_agent_settings` after the person
  confirms.
- **Accepting** saves through the same settings service as the Agents page
  (validation, audit, lending of access). The agent only acts on it if it
  is already allowed to act within limits (ADR-151).

### ADR-177 AgaaS: the waste & expiry agent — Accepted (built)

Decision (2026-11-29, with the product owner): a sixth agent looks at the
cost side of stock: what will likely expire before it is used, and waste
above normal. It proposes only (autonomy SUGGEST); moving stock between
branches stays a person's decision.

- **Runs as** someone with `inventory.valuation.view`, over the warehouses
  they may see stock values for (or those chosen in its settings). Daily,
  like the others, with the same identity, metering, explanation,
  investigation, performance and MCP rules.
- **Stock at risk of expiry.**
  - Lots (available, not on recall hold, not yet expired) expiring within
    the horizon (default 7 days).
  - Average daily usage per warehouse and product over the usage window
    (default 28 days), counted as stock health counts usage (ADR-106):
    consumption and customer deliveries, net of reversals.
  - Likely unused = all usable stock of the product in the warehouse minus
    usage until the expiry day, at most the lot itself. No usage means the
    whole lot is at risk.
  - Reported with quantity, days left and value at the warehouse's moving
    average cost (ADR-021), largest value first, at most 30.
  - Expired stock is the food safety agent's (ADR-142), not repeated.
- **Transfer proposals** (`TRANSFER`): when another active warehouse with
  the same currency uses the product, the one that could use the most of
  it before the expiry day — after one day in transit, on top of what it
  already holds — gets up to the likely unused quantity (and no more than
  is available in the source bucket). Approving, by whoever may move stock
  out of the source warehouse (`inventory.transfer`), makes a draft
  shipment with that lot (ADR-026 shipments); a person dispatches it. If
  the stock changed meanwhile, the approval is refused.
- **Waste above normal.** Per warehouse and product, write-offs (net of
  reversals, at their ledger value) in the last 7 days against the weekly
  average of the 8 weeks before: reported when above that average by the
  set percent (default 100 %) and at least the set value (default 0, in
  the warehouse's currency). A product with no earlier weeks has no normal
  and is not reported. At most 30, largest first.
- **Settings:** warehouses, horizon days, usage days, waste increase
  percent, minimum waste value.
- **Schema.** Agent kind `WASTE_EXPIRY`; proposal kind `TRANSFER` added to
  the check (migration `20270216090000_waste_expiry_agent`).

### ADR-178 AgaaS: the labour vs sales agent — Accepted (built)

Decision (2026-11-29, with the product owner): a seventh agent compares
what labour cost and where people worked with what was sold. It proposes
only (autonomy SUGGEST); who works when stays a manager's decision, and the
agent changes no shift.

- **Runs as** someone with `rosters.manage`, `payroll.view` and POS view,
  over the branches they manage rosters for (or those chosen).
- **Every target is entered**, none preset: a labour cost target (% of net
  sales) and a range of sales per labour hour (at least / at most). Empty
  targets are not checked; with none set it reports that and judges
  nothing (`LABOUR_TARGETS_MISSING`).
- **Labour share**, last full roster week (Monday to Sunday, the rosters'
  week, ADR-128): worked labour cost as the roster shows it (published
  shifts compared with clock-ins, straight time at monthly pay; shifts of
  people without a salary record are counted and named as not costed)
  against POS net sales of paid orders that week. Above the target:
  `LABOUR_SHARE_HIGH` (WARNING).
- **Staffing by hour**, over the last N full weeks (default 4): worked
  minutes per local weekday and hour from clock-in sessions with both
  punches (a missing punch is never guessed), and POS net sales by the
  hour they were ordered. Averaged per week; an hour with people at work
  whose sales per staff-hour are below the minimum is over-staffed, above
  the maximum under-staffed. Consecutive hours of a weekday in the same
  direction form one band (at most 20 per branch), with the average staff,
  average sales an hour and a suggested headcount (sales ÷ the middle of
  the range). Hours with nobody at work are not judged.
- **Roster review proposals** (`ROSTER_REVIEW`): one per branch and coming
  week when there are bands, listing them; never proposed twice for the
  same branch and week, whatever happened to it. Taking it on, by whoever
  manages the branch's rosters, records the decision; the manager adjusts
  the roster.
- **Settings:** branches, labour target, the sales-per-labour-hour range,
  weeks to look at.
- **Schema.** Agent kind `LABOUR_SALES`; proposal kind `ROSTER_REVIEW`
  added to the check (migration `20270217090000_labour_sales_agent`).

### ADR-179 AgaaS: billing per agent switched on — Accepted (built)

Decision (2026-11-29, with the product owner): plans can charge for each
agent an organization has switched on, prorated by the days it was on —
the "billing by agent" of ADR-140. Charging by outcome was already
possible: plans price proposals approved (`agent.approvals`) and actions
agents carried out (`agent.actions`).

- **A metered item, not a new kind of price.** `agent.days_on`: once a day
  per organization (job `usage.agentDays`, from the first hour in its time
  zone, once per local day), one for each agent switched on, by agent,
  while the agents module is on. It shows in the usage page, the usage
  statement CSV and in limits like the other items.
- **Priced by the operator** like any item (ADR-147): an amount included,
  a price, per 1 / 1 000 / 1 000 000 units. A monthly fee per agent is
  entered as a price per agent-day (for example 100 a month ≈ 3.3333 a
  day); nothing is preset.
- The item is added to the usage metric check (migration
  `20270218090000_agent_days`).

### ADR-180 AgaaS: the Agents overview — Accepted (built)

Decision (2026-11-29, with the product owner): one page is the front door
to the agents, so an owner sees all seven at a glance instead of opening
each page.

- **Where.** Agents → Overview, the first tab of the Agents group; the
  main menu's "Agents" opens it.
- **Tiles:** proposals waiting for this person (as in their inbox),
  actions scheduled by agents, whether agent actions are paused; for
  settings managers also this month's AI tokens and agent actions against
  their limits (ADR-146) and agent-days (ADR-179).
- **A row per agent the person may see:** on or off and its autonomy, the
  last run with its status (linked), proposals waiting for this person,
  this month's runs (and failed), approved, rejected and done by the
  agent, AI tokens; for settings managers the agent-days this month. Links
  to runs, inbox and (settings managers) settings.
- **Read only**, through the same services as the other Agents pages, so
  the same rules on who sees what apply; nothing is stored.

### ADR-181 AgaaS: the supplier prices agent — Accepted (built)

Decision (2026-11-29): an eighth agent watches what suppliers charge. It
proposes only (autonomy SUGGEST); choosing a supplier stays a buyer's
decision.

- **Runs as** someone who manages suppliers across the organization
  (`suppliers.manage`) and may see the catalog.
- **Price rises.** For each supplier and product received in the last 7
  days: the latest posted receipt's price per base unit against the
  quantity-weighted average of that supplier's receipts of the product in
  the 90 days before it, in the receipts' currency. Above the set percent
  (default 10 %): `SUPPLIER_PRICE_RISE` (WARNING), largest first, at most 30. The same rise is reported on each run for the 7 days.
- **A cheaper supplier.** Among the product's approved, active suppliers
  with a price no older than the set age (default 90 days), each price
  turned into a price per base unit through the supplier's purchase unit,
  compared only in the preferred supplier's currency: the cheapest other
  one, if it saves at least the set percent (default 5 %), is reported
  (`CHEAPER_SUPPLIER`) and proposed as preferred (`SUPPLIER_SWITCH`, one
  open per product; not again for 30 days after an approval).
- **Approving**, by whoever manages suppliers, makes it the product's only
  preferred supplier (`setPreferredSupplier`, audited
  `supplier.preferred_set` with the previous ones). Reorder planning then
  orders from it; open orders are not changed.
- **Settings:** price rise percent, switch saving percent, price age days.
- **Schema.** Agent kind `SUPPLIER_PRICES`; proposal kind
  `SUPPLIER_SWITCH` added to the check (migration
  `20270219090000_supplier_prices_agent`).

### ADR-182 AgaaS: the customer win-back agent — Accepted (built)

Decision (2026-11-29): a ninth agent finds regular guests who stopped
coming and prepares a win-back campaign. It proposes only (autonomy
SUGGEST); messaging guests stays a person's decision, and it never writes
the message.

- **Runs as** someone who manages customers (`customers.manage`).
- **Lapsed regulars** (as segment conditions, ADR-118, so the segment made
  later holds exactly the guests counted): at least N paid orders (default 3) in the last 365 days, last visit more than the lapsed days (default 45) and no more than the lost days (default 180) ago. Reported
  (`LAPSED_REGULARS`) with how many, how many agreed to receive offers
  (ADR-068) and what they spent in the year.
- **The message is a person's.** The settings hold the channel (SMS,
  WhatsApp, e-mail with a subject) and the message (`{name}` for the
  first name, as campaigns allow). Without one it only reports and says
  so (`WIN_BACK_MESSAGE_MISSING`).
- **Proposal** (`WIN_BACK_CAMPAIGN`), when a message is set and someone is
  reachable: not while another is open, nor within 30 days after one was
  taken on. Approving, by whoever manages customers, saves a segment with
  these conditions (consenting guests only) and a draft campaign on it
  with the message, leaving out guests messaged in the last 30 days
  (ADR-119). Launching stays a person's, and waits for a messaging
  provider.
- **Settings:** lapsed and lost days (lost after lapsed), minimum orders,
  channel, message, subject.
- **Schema.** Agent kind `WIN_BACK`; proposal kind `WIN_BACK_CAMPAIGN`
  added to the check (migration `20270220090000_win_back_agent`).

### ADR-183 AgaaS: agent health alerts — Accepted (built)

Decision (2026-11-29, with the product owner): an agent that quietly stops
working is worse than one that is off, so the app watches the switched-on
agents and says when one needs a person.

- **Issues** (pure rules, `health-rules.ts`):
  - **FAILING**: its last two runs failed.
  - **NO_ACCESS**: the person it runs as (ADR-140) no longer has the access
    its work needs — left the organization or changed role. It is switched
    on again as someone who can.
  - **NOT_RUNNING**: no run since its last scheduled slot (the latest of its
    weekdays at its hour, ADR-157, in the organization's time zone), once 2
    hours have passed; not before the agent was last saved.
- **Where.** On the Agents overview (ADR-180) as a red badge per agent; and
  an hourly job (`agents.health`) notifies settings managers in the app
  (`AGENT_HEALTH`), once a day per agent and issue, with a link to the
  overview. Nothing is sent outside the app.
- Read-only; no agent is switched off or changed by it.

### ADR-184 AgaaS: outside agents suggest next steps on runs — Accepted (built)

Decision (2026-11-30, with the product owner): customers' own agents can
not only read and decide over MCP (ADR-143) but also put a next step they
suggest in front of a person, the way Claude's investigations do (ADR-149).

- **MCP tool `propose_follow_up`** (`mcp:decide`): on one agent run, a
  next step of kind MESSAGE, CHECK or CHANGE with a title and a body
  (optionally in Arabic; otherwise the same text is shown in both
  languages) and the outside agent's name as source.
- **The same follow-up** (`FOLLOW_UP`) on the run's agent: seen and taken
  on by the same people (settings managers, or whoever could do that
  agent's work), shown in the inbox with "Suggested by an outside agent".
  Taking it on records who did; nothing else changes and nothing is sent.
- **Rules:** only on a run the key's person may see (else "not found"),
  by someone who could take it on; at most 5 open follow-ups from outside
  agents per run, so a looping agent cannot flood the inbox; audited
  (`agent.follow_up_created`, with the MCP request id).

### ADR-185 AgaaS: preview an agent before switching it on — Accepted (built)

Decision (2026-11-30, with the product owner): a settings manager can see
what an agent would find and propose with its settings before it runs for
real, to tune thresholds and targets without filling the inbox.

- **Preview** runs the agent's own work once, as the person asking (who
  must be able to do that work), with the agent's saved settings — or, in
  the service, settings as typed, validated like a save. The agent can be
  off.
- **Nothing is kept**: no run, no proposal, no draft (always as SUGGEST, so
  replenishment drafts no orders), no Claude explanation or investigation,
  no usage counted, no notification.
- It shows the findings and the proposals by kind and title. A real run
  also leaves out what people paused (ADR-155) or approved recently, and
  keeps one open proposal per record, which a preview does not apply.
- **Where.** "Preview with the saved settings" under each agent on the
  Agents page opens a read-only page; over MCP, `preview_agent`
  (`mcp:read`, settings managers) after saving settings with
  `update_agent_settings`.
- The per-agent work is one function shared by real runs and previews, so
  a preview cannot drift from what a run does.

### ADR-186 AgaaS: waste & expiry and supplier prices may act within limits — Accepted (built)

Decision (2026-11-30, with the product owner): amends ADR-177 and ADR-181,
which kept these agents to proposals. Like replenishment, food safety and
menu & margin (ADR-145), they may now earn acting by themselves, within
limits the customer sets.

- **Waste & expiry** carries out a transfer (makes the draft shipment) when
  its value is in the organization's currency and no more than the set
  amount (`maxTransferValue`, default 0: never alone), at most N a run
  (default 3), after the hold (default 4 hours). Its person must also be
  allowed to move stock out of the warehouse, or the action goes back to
  the inbox with the reason.
- **Supplier prices** makes the cheaper supplier preferred when the saving
  is at least the acting percent (`actSavingPercent`, default 10 %, set
  apart from the proposing percent), at most N a run (default 1; 0: never
  alone), after the hold (default 24 hours).
- **The same rules as the other acting agents:** raised from the
  Performance page with its readiness hint and the "I have read this
  record" confirmation (ADR-151); the hold during which anyone who could
  decide can stop it; the kill switch; the monthly limit on agent actions
  (ADR-146); audited and shown as done by the agent.

### ADR-187 AgaaS: invoice matching may accept small differences within limits — Accepted (built)

Decision (2026-11-30, with the product owner): amends ADR-142, which kept
accepting supplier differences to people. Like the other acting agents
(ADR-145, ADR-186), invoice matching may now earn acting by itself.

- **What it does alone:** accepts a mismatched draft invoice with its credit
  note request (the same exception approval and note a person would give)
  when the credit is in the organization's currency and no more than the set
  amount (`maxCreditAmount`, default 0: never alone), at most N a run
  (default 3), after the hold (default 24 hours). Nothing is sent to the
  supplier; the invoice is still posted by a person.
- **Separation of duties holds:** the agent acts as its person, so an
  invoice that person entered cannot be accepted by the agent either; the
  action goes back to the inbox with the reason, as for any failed action.
  Printed totals that do not add up are still never accepted.
- **The same rules as the other acting agents:** raised from the
  Performance page with its readiness hint and record confirmation
  (ADR-151), the hold, the kill switch, the monthly action limit (ADR-146),
  audited and shown as done by the agent. Labour vs sales, daily close and
  win-back still only propose.

### ADR-188 AgaaS: agent activity timeline — Accepted (built)

Decision (2026-11-30, with the product owner): one feed, Agents → Activity,
of everything the agents did and what people did with it, newest first, so
a manager can answer "what happened with the agents this week" without
opening the inbox, runs and audit log separately.

- **Built only from existing records:** runs (ran or failed, with findings
  and proposal counts), proposals (made; scheduled to act, with the time it
  was due; approved by a person; done by the agent; rejected with the
  reason), stops of scheduled actions from the audit trail, and — for
  settings managers only — settings changes, trust raised or lowered and
  the kill switch. No new table.
- **Each person sees what they already could:** runs of the agents they
  may see (as on Runs) and the proposals they could decide (as in the
  Inbox; the inbox's rules are now one shared function). Another
  organization sees nothing.
- **Filters:** agent, branch, event and days (the last 7 by default, at
  most 92, never the future). A branch keeps its proposals, including those
  for its warehouses, and leaves out runs and organization-wide events,
  which belong to no branch; the page says so. At most 500 events are shown,
  with a note to narrow the filters.
- **Export:** CSV and Excel of the same rows (ADR-089), and an MCP read
  tool `get_agent_activity` with the same rules.

### ADR-189 AgaaS: ask your agents — Accepted (built)

Decision (2026-11-30, with the product owner): a manager can ask, in
English or Arabic, what the agents found, proposed and did and what needs
them now, on Agents → Ask. Claude answers from the agents' own records.

- **A third assistant mode, AGENTS,** next to the business assistant
  (ADR-122) and the food consultant (ADR-131): same key and switch, daily
  question limit, monthly AI limit (ADR-146), personal-data scrubbing,
  private conversations kept 90 days, and an audit that records the tools
  read, never the question. It needs the assistant right and an agent the
  person may see; conversations are listed apart and keep their mode.
- **Read-only agent tools:** `agents_overview`, `agent_activity` (the
  ADR-188 timeline), `agent_run`, `agent_proposals` and `agent_performance`,
  each calling the service behind the matching page as the person asking,
  so it sees only what they may see. People appear as "you", "a person" or
  "the agent"; no staff names are sent to the model.
- **It never acts:** nothing is approved, rejected, stopped, run or changed
  from a conversation; the answer says where to act (inbox, settings,
  Performance). Answers link the pages they read.
- Tested with a scripted stand-in for Claude; live once an organization's
  key passes the connection test, as for the other assistant modes.

### ADR-190 AgaaS: per-branch agent settings — Accepted (built)

Decision (2026-11-30, with the product owner): the agents that work branch
by branch — daily close, food safety and labour vs sales — can be switched
off for a branch or use that branch's own thresholds, instead of one setting
for the whole organization.

- **Branch exceptions** (`branchOverrides`) per agent: a branch, "off", and
  any of that agent's thresholds — daily close: cash tolerance, void and
  sales-drop percents; food safety: compliance score and expiry days;
  labour vs sales: labour target and sales per labour hour. A blank keeps
  the organization's value. One entry per branch.
- **One run, several plans:** the organization's settings for every other
  branch, then one plan per branch with its own; results are put back
  together as one run (counts added, lists joined, findings by severity), so
  the inbox, limits, explanations, preview and billing see one run as
  before. An exception for a branch outside the agent's chosen branches is
  ignored.
- **Access fix found on the way:** the chosen branches and the agent's
  person's access were combined so that one replaced the other — daily
  close and food safety ignored the chosen branches when the person had
  branch-limited access, and labour vs sales could look beyond that access.
  They are now both applied (and the skipped branches on top).
- Set on the Agents page ("Branch exceptions") and over MCP
  (`update_agent_settings`, branches by code). Replenishment and waste &
  expiry already work per warehouse (ADR-174, ADR-177).

### ADR-191 AgaaS: several runs a day — Accepted (built)

Decision (2026-11-30, with the product owner): replenishment, food safety
and waste & expiry may run at up to three more local hours besides their
main hour (for example 06:00, 11:00 and 15:00), on the same weekdays. Stock,
expiry and food-safety records change during the day; the daily close
checks a finished day and the other agents look at weeks or months, so they
keep one run a day (refused with AGENT_ONCE_A_DAY).

- `agents.extra_run_hours` (at most 3, each 0–23, checked in the database
  too); the main hour is never repeated.
- The job runner enqueues the latest hour that has come. The first hour of
  the day keeps the once-a-day job key, so adding hours never runs an agent
  twice that morning; later hours add the hour to the key. A runner that
  was down catches up only the latest hour, never a burst.
- Each run is a normal run: inbox, one open proposal per record, limits,
  hold and kill switch, explanations and investigations, usage. Billing
  per agent switched on counts days, not runs (ADR-179), so it is
  unchanged. The health check covers every hour (ADR-193).
- Set under "Also run at" on the agent's settings and over MCP
  (`update_agent_settings` with `extraRunHours`).

### ADR-192 AgaaS: agents briefing — Accepted (built)

Decision (2026-11-30, with the product owner): customers' own agents (MCP)
and "Ask your agents" (ADR-189) get one ready-made call, `agents_briefing`,
instead of stitching several tools together.

- **What it holds:** proposals waiting for the person (count and the 10
  oldest, with hours waited); what the agents will carry out by themselves
  and when (count and the next 10); switched-on agents with health problems
  (ADR-183); which agents are on, how far they may go and their last run;
  and over the last days (7 by default, 1–31) a count per agent of runs,
  failed runs, proposals, approvals, rejections, actions done alone and
  stops, with up to 15 notable events (done alone, stopped, rejected,
  failed, trust and kill-switch changes).
- **Same rules as the pages:** built from the overview, inbox and activity
  timeline (ADR-180, ADR-188) as the person asking; people appear as "you",
  "a person" or "the agent". When the timeline holds more than 500 events
  the counts say so (`more`).
- Read only, `mcp:read` scope; listed first among the agent tools.

### ADR-193 AgaaS: health checks every run hour — Accepted (built)

Decision (2026-11-30, with the product owner): amends ADR-191, whose health
check looked only at the main hour. For an agent with extra run hours, the
"not running" alert (ADR-183) now looks at the latest of all its hours whose
two hours of grace have passed: the agent's latest run must have started at
or after that hour on that day. A run at 06:00 no longer hides a missing
11:00 run. Agents that run once a day are checked exactly as before (any run
on the slot's day counts). Alerts stay once a day per agent and issue.

### ADR-194 AgaaS: notes on agent proposals — Accepted (built)

Decision (2026-11-30, with the product owner): people can leave a short
note on an open or scheduled agent proposal ("checking with the supplier",
"done by hand") so a team can coordinate before someone decides.

- **Who:** anyone who could decide the proposal (the inbox's rules); others
  get "not found". Only while it is OPEN or SCHEDULED; a note changes nothing
  about the proposal or its hold.
- **What:** 1–500 characters, e-mail addresses and phone numbers removed,
  at most 30 per proposal; kept as written (the app may only add and read
  them; no edits or deletes). The audit records that a note was left and its
  length, never the text.
- **Where it shows:** under the proposal in the inbox with the author's name
  and time; as "Note left" in the activity timeline (ADR-188); in the
  briefing (ADR-192) as the number of notes and the latest; over MCP in
  `list_agent_proposals` and with the new `comment_on_agent_proposal`
  (`mcp:decide`). For Claude ("Ask your agents") the text is passed without
  names.

### ADR-195 AgaaS: weekly summary with the briefing — Accepted (built)

Decision (2026-11-30, with the product owner): the weekly agent summary
(ADR-153) also says what needs the person now, from the briefing (ADR-192):
proposals waiting and how long the oldest has waited, actions the agents
will take by themselves, and agents with problems. It is still sent as the
in-app notification on the first day of the organization's week; no e-mail
is sent until an e-mail provider is chosen (Q-10). A week with no agent work
is still sent when something is scheduled or an agent has a problem.

The Agents → Weekly page gets a "Right now" card with the same: the oldest
waiting proposals with their latest note (ADR-194), the next actions the
agents will take and when, and agents with problems, each linking to the
inbox or the overview.

### ADR-196 AgaaS: ask a teammate in a note — Accepted (built)

Decision (2026-11-30, with the product owner): a note on an agent proposal
(ADR-194) may name one teammate to look at it, picked from a list in the
inbox.

- **Who can be asked:** active members, other than the writer, who could
  decide that proposal themselves (the inbox's rules); anyone else is
  refused (MENTION_CANNOT_DECIDE), and the database refuses naming oneself.
- **What they get:** an in-app notification, "A teammate asked you to look
  at an agent proposal", with the proposal's title and a link to the inbox;
  they can turn the kind off like any other. No e-mail (Q-10).
- **Where it shows:** "asked …" next to the note in the inbox; `asked` in the
  notes of `list_agent_proposals` over MCP (naming someone over MCP: ADR-197). The audit records that someone was asked, not who or the text.

### ADR-197 AgaaS: ask a teammate over MCP — Accepted (built)

Decision (2026-11-30, with the product owner): closes the gap left by
ADR-196. Over MCP, `list_agent_proposals` gives each open or scheduled
proposal its `mentionable` list (userId and name of the other people who
could decide it, as the inbox's picker), and `comment_on_agent_proposal`
takes an optional `mentionUserId` from that list. The same rules apply:
anyone else is refused, the person asked gets the in-app notification, and
the tool asks the calling agent to confirm with its person before naming
someone. Needs the `mcp:decide` scope like every write.

### ADR-198 AgaaS: quick notes on agent proposals — Accepted (built)

Decision (2026-11-30, with the product owner): notes on proposals (ADR-194)
get quick-pick texts, so people note faster and in the same words.

- Settings managers set the organization's list on the Agents page: one
  per line, at most 10 of up to 80 characters (checked in the database
  too), blanks and duplicates dropped, contact details removed; audited
  with the count. Empty uses three built-in ones in the person's language:
  "Checking with the supplier", "Done by hand", "Waiting for the delivery".
- In the inbox a "Quick note" picker sits next to the text box; a typed note
  wins over the pick. The note is stored and shown like any other.

### ADR-199 AgaaS: quick notes over MCP — Accepted (built)

Decision (2026-11-30, with the product owner): `list_agent_proposals` also
returns `quickNotes`, the organization's quick notes (ADR-198), or the
built-in three in English when it has set none, and
`comment_on_agent_proposal` asks outside agents to prefer one of them when
it fits, so notes from customers' own agents read the same as people's.

### ADR-200 AgaaS: each agent's share of the monthly limits — Accepted (built)

Decision (2026-12-01, with the product owner): the Agents overview (ADR-180)
already showed settings managers the month's AI tokens and agent actions
against the organization's limits, and each agent's AI tokens. It now also
shows, per agent, its share of those limits: its AI tokens as a percent of
the AI token limit, and the actions it carried out by itself as a percent of
the agent action limit (ADR-146), to one decimal ("<0.1" for a trace, more
than 100 when over). With no limit it says "no limit". Settings managers
only, like the usage tiles; computed from the same month figures.

### ADR-201 AgaaS: the daily close agent may hold a till left open — Accepted (built)

Decision (2026-12-01, with the product owner): closing a shift needs a real
cash count, so no agent closes one. Instead the daily close agent proposes,
for each shift still open after the day it checked, to **hold the till**, and
once trusted may do so itself within limits.

- **A hold** (`pos_shifts.held_at`, who and why): the till takes no orders
  made after the hold (SHIFT_HELD); orders made before it, such as an
  offline till catching up, are still accepted. Nothing about the cash is
  assumed. Counting and closing the shift as usual ends the hold; a branch
  POS manager can also release it from the shift page. Holding and
  releasing need `pos.manage` at the branch; both are audited. The shift
  stays fixed in the database apart from closing and the hold.
- **Proposals** (HOLD_TILL): one per open shift not already held, with the
  register, branch, the day it opened and hours open; decided by whoever
  manages that branch's POS.
- **Acting within limits:** hold by itself a shift open at least
  `holdAfterHours` (default 0: never alone), at most N a run (default 3),
  after the hold time (default 1 hour). Same earned trust (ADR-151), kill
  switch and monthly action limit as the other acting agents; if the
  agent's person cannot manage that branch's POS, the action returns to the
  inbox.
- **At the till:** a held shift shows a banner on the cashier screen saying
  the till takes no new orders, why, and a link to count and close the
  shift, so the cashier is not left with only a refused order.

### ADR-202 AgaaS: usage share in the agents briefing — Accepted (built)

Decision (2026-12-01, with the product owner): the agents briefing (ADR-192),
and so MCP `agents_briefing` and "Ask your agents", also carries `limits`
for settings managers: this month's AI tokens and agent actions against the
organization's limits, and per agent with any use its AI tokens, actions
done alone and their share of each limit, as on the overview (ADR-200).
Others get `limits: null`, as the overview hides usage from them.

- **By hand:** a branch POS manager can also hold an open shift from its
  page, with a reason, the same hold as the agent's. Covered end to end by
  tests/e2e/till-hold.spec.ts (hold, the till's banner, release, selling
  again).

### ADR-203 Render demo without demo data (numbered ADR-163 on the deploy branch) — Accepted (built)

Decision (2026-11-29): the Render demo (ADR-076) no longer loads the
`[DEMO]` seed, and its existing demo data is removed by emptying the whole
database.

- `render.yaml` runs only `prisma migrate deploy` before each deploy.
  `ALLOW_DEMO_SEED` and `SEED_PASSWORD` are gone from the Blueprint.
- The database is emptied with `prisma migrate reset --force` from the web
  service's Shell. It drops the schema and re-applies every migration, so
  no append-only rule is bypassed. Picking out only the `[DEMO]`
  organizations is not possible without bypassing those rules: about 30
  tables (ledger, audit, ZATCA, salaries and others) refuse deletes.
- Rehearsed here on PostgreSQL 16 with a non-superuser owner that can create
  roles, as on Render. Demo seeded (2 organizations, 5 users, 37 ledger
  entries, 144 audit events), then emptied: 0 rows each. Afterwards the
  120 migrations, 144 triggers and 810 `fa_tenant` grants were all back.
  `fa_tenant` is created only if missing, so it survives the reset.
- After the reset, the first person signs up at `/sign-up` and creates an
  organization. `PLATFORM_ADMIN_EMAILS` still names the operators (ADR-147).
- `prisma/seed.ts` stays for local development (`pnpm db:seed`). It still
  refuses `NODE_ENV=production` unless `ALLOW_DEMO_SEED=true`.

### ADR-204 Menu categories sold only during their hours (numbered ADR-164 on the deploy branch; the migration comment keeps that number) — Accepted (built)

Decision (2026-11-29): a menu category can be limited to its hours when
sold, not only on menu boards. Breakfast from 06:00 to 11:00, for example,
is then offered at the till, on checks, at kiosks and on the online
ordering page only in that window.

- **One set of hours.** The category's existing hours (ADR-133, HH:MM in
  the branch's time zone, may run past midnight) plus a switch, "Sell only
  during these hours" (`menu_categories.sell_in_hours_only`). The switch
  needs the hours (form and database CHECK). Without it, the hours limit
  menu boards only, as before.
- **When an item counts as ordered.** The same moments as promotions
  (ADR-067):
  - counter orders: the time the till took the order, so an order queued
    offline in the window and sent later is accepted;
  - checks: the time the item was added. Paying a check later is never
    refused for an item the kitchen already has;
  - guest orders (web and kiosk): the time the guest orders, also for a
    later pick-up time.
- **Refused by the server.** The shared pricing step refuses an item
  outside its hours with `MENU_ITEM_OUTSIDE_HOURS`, naming the item and its
  hours. Kitchen waste and voids are not checked.
- **Delivery platforms are not checked.** They keep their own menu hours,
  and their orders arrive already taken and paid.
- **Screens.** The menu feed gives each category its selling hours. The
  till and the ordering pages hide items outside them, re-checked every
  half minute; the check screen filters them on its 20-second refresh. The
  till also refuses a scanned item outside its hours, and stops payment
  when the cart holds one, with the same message as the server.
- **Not yet**: different hours per branch or per weekday; time-based
  prices other than promotions (ADR-067 already gives a percentage off by
  weekday and time window).

### ADR-205 AgaaS: the delivery payouts agent — Accepted (built)

Decision (2026-12-01, with the product owner): a tenth agent, for whoever
manages payments, checks the delivery-platform payout statements imported
in the last days (ADR-075, default 60) against the organization's delivery
orders, and proposes what the platform still owes as one claim per payout.

- **What it claims, from the records only:** accepted orders of the
  payout's period that no payout paid (at our order total); orders paid
  short (the difference); commission and fees above an agreed share of
  gross, when one is set (the excess on the statement's gross); and a bank
  transfer short of the statement's net, when the amount received was
  entered. A finding per payout with anything owed; a claim proposal
  (PAYOUT_CLAIM) from a set amount (default 1).
- **Propose only.** The claim carries the items and a message ready to send
  to the platform; approving means a person takes it on and sends it.
  Nothing is sent and no payout, order or ledger record changes. One open
  claim per payout.
- Amounts are in the organization's currency, as payout statements are
  (one currency per file, ADR-086).
- The usual agent rules: switched on and run as someone who manages
  payments, preview, health, activity, briefing, Ask and MCP.

### ADR-206 AgaaS: the allergen labels agent — Accepted (built)

Decision (2026-12-01, with the product owner): an eleventh agent, for whoever
can read nutrition and recipes, checks each recipe's latest approved label
(ADR-040) against the data it would be calculated from today.

- **Out of date** when the recipe has another active version, or the
  fingerprint of its inputs changed (ingredients, sub-recipes, allergen and
  nutrition declarations or their verification). Each such label is a
  finding with the allergens the data now shows that the label does not,
  and the other way round. A label missing an allergen is **critical**;
  otherwise it is a warning.
- **Proposal (RELABEL):** make a new label. Approving, by someone who makes
  labels (`nutrition.manage`), creates one waiting for review by a second
  person (`labels.approve`), exactly as by hand. Nothing is proposed while a
  new label already waits for review, or while the data is incomplete for a
  label (the finding says so). The agent never changes a declaration or
  approves a label. Propose only.
- **Optional report** (on by default): active dishes whose allergens are not
  established, as an information finding with examples.
- Analysts, who can read nutrition and recipes, see its runs.

### ADR-207 AgaaS: agreed commission per delivery platform — Accepted (built)

Decision (2026-12-02, with the product owner): amends ADR-205. The delivery
payouts agent can hold an agreed commission and fees rate per platform
(`connectorRates`, per delivery connector), used in place of the general
rate for that platform's payouts; a platform without one uses the general
rate, and with neither, commission is not checked. Set under "Agreed rate
per platform" on the agent's settings, and over MCP
(`update_agent_settings`, platforms by name).

### ADR-208 AgaaS: a branch's own run hour — Accepted (built)

Decision (2026-12-02, with the product owner): branches do not record
opening hours, so instead of scheduling against them, a branch exception
(ADR-190) of daily close, food safety or labour vs sales may set its own
run hour, in the branch's time zone (or the organization's when it has
none).

- **Scheduling:** the organization run keeps the agent's hour (and extra
  hours, ADR-191) and leaves out the branches with their own hour; each of
  those gets its own job at its hour on the agent's weekdays, with its own
  job key, so nothing runs twice. Run now still covers every branch.
- **Each run is recorded with its branch** (`agent_runs.branch_id`, null for
  organization runs). The daily close checks the day that ended in the
  branch's time zone and catches up (ADR-159) only on that branch's own
  runs; the organization run only on organization runs.
- A branch switched off, or outside the agent's chosen branches, gets no
  run. Set under the branch exceptions on the agent's settings ("Runs for
  this branch at") and over MCP (`runHour` in a branch exception).

### ADR-209 AgaaS: the allergen labels agent may make new labels within limits — Accepted (built)

Decision (2026-12-02, with the product owner): amends ADR-206.

- **Acting within limits:** once raised from the Performance page (ADR-151),
  the agent may make the new label itself, at most N a run
  (`maxActionsPerRun`, default 0: never alone), after the hold (default 4
  hours), with the kill switch and the monthly action limit. The label still
  waits for review by a second person; the agent never approves one. Its
  person must be able to make labels, or the action goes back to the inbox.
- **Fix found on the way:** relabel proposals were keyed to the recipe, so
  the rule that proposes nothing again for 30 days after an approval
  (ADR-142) held back a new proposal when a recipe changed again soon after
  a relabel, leaving only the finding. Proposals are now keyed to the
  out-of-date label (`entityType` `recipe_label`, recipe in the detail):
  once a new label is approved, a later change gets its own proposal.
  Proposals made before carry the recipe as their record and still approve;
  for a recipe with such an open proposal, a second one may appear once.

### ADR-210 AgaaS: branch runs shown on the Runs page and in the activity — Accepted (built)

Decision (2026-12-02, with the product owner): follows ADR-208.

- **Runs page:** a "For" column shows the branch a run was made for at its
  own hour, or "All branches" for an organization run. A filter shows all
  runs, organization runs only, or one branch's own runs (`?branch=`).
- **Activity (ADR-188):** with a branch chosen, the timeline now includes
  that branch's own runs, with the branch code on the run line; organization
  runs and settings changes still belong to no branch and are left out.
- **MCP:** `list_agent_runs` returns each run's `branch` code, or null.
- Who sees a run is unchanged: any person who may see the agent's runs.

### ADR-211 AgaaS: health alerts for branch runs — Accepted (built)

Decision (2026-12-02, with the product owner): amends ADR-183 and ADR-193
for branches with their own run hour (ADR-208), whose runs the health check
did not look at.

- **Organization runs:** the agent's failing and not-running checks look
  only at runs with no branch, at the agent's hours. A branch's own run no
  longer hides a missing organization run.
- **Each branch with its own hour:** checked on its own runs, at its hour in
  its time zone (or the organization's), on the agent's weekdays, with the
  same two hours of grace: FAILING when its last two runs failed,
  NOT_RUNNING when nothing ran for it since its slot. A Run now covers every
  branch (ADR-208), so it counts as each branch's run. Branches switched off,
  outside the chosen branches or archived are not checked. Access (NO_ACCESS)
  stays with the agent.
- **Where:** a badge per branch on the Agents overview ("Branch AAA: …"); the
  hourly notice to settings managers names the branch, once a day per agent,
  issue and branch; `agents_briefing` lists the branches by code under the
  agent's problems.
- **Fix found on the way:** health notices for the delivery payouts and
  allergen labels agents (ADR-205, ADR-206) were worded as the win-back
  agent's; each now names its own agent, in English and Arabic.

### ADR-212 AgaaS: branch managers see their own branches' agent work — Accepted (built)

Decision (2026-12-02, with the product owner): follows ADR-208 and ADR-211.
A person whose roles all hold at branch or warehouse level (a branch
manager, say) now sees the agents' work for their branches only.

- **Their reach:** the branches of their branch-level roles and the branches
  of their warehouse-level roles. Master-data reads, which every role holds
  across the organization (ADR-027), don't count. Anyone with a role across
  the organization, settings managers included, sees everything as before.
- **Runs:** the organization's runs and their branches' own runs (ADR-208).
  This applies to the Runs page and its filter, a run's page (another
  branch's own run is "not found"), the activity timeline and its branch
  list, and the last run on the overview.
- **Health (ADR-211):** branch badges on the overview and in the briefing
  only for their branches. The agent's own issues still show.
- **Briefing and weekly summary (ADR-192, ADR-195):** built from the above,
  so they follow it, and the briefing names their branches (`yourBranches`).
- **Unchanged:** proposals already follow who could decide them, and
  settings and trust stay with settings managers.

### ADR-213 AgaaS: a failed scheduled run is retried once — Accepted (built)

Decision (2026-12-02, with the product owner): a scheduled run that fails
for an unexpected reason (a timeout, a lost connection, a conflict with
another write) is tried once more an hour later, so a short outage doesn't
cost a day's checks.

- **Which failures:** unexpected errors and conflicts. A refusal a retry
  can't change, such as the person's access (NO_ACCESS), the feature
  switched off, or invalid settings or data, is not retried; health alerts
  (ADR-183) say so.
- **Once:** a retry that fails is not retried again. Its job key is the
  failed run's, so it is never queued twice.
- **Skipped** when the agent is switched off by then, or when it has run
  successfully since for the same scope (ADR-208). A Run now counts for
  every branch.
- **As what:** the same scope (one branch at its own hour, or the rest), as
  the agent's person at that time. Daily close catches up the unchecked
  days (ADR-159), so the failed day is checked.
- **Recorded:** runs get a new trigger, `RETRY` ("Retry" on the Runs page,
  over MCP and in the activity). Migration `20270302090000_agent_run_retry`.
  Health: one failure followed by a successful retry is healthy; a failed
  retry makes two failures in a row, which is FAILING.

### ADR-214 AgaaS: an organization run seen from a person's branches — Accepted (built)

Decision (2026-12-02, with the product owner): follows ADR-212. An
organization-wide run covers every branch. A person whose roles hold at
branch or warehouse level now sees, on its page, over MCP (`get_agent_run`)
and in Ask your agents (`agent_run`), only what belongs to their branches.

- **Findings, branch figures and proposals:** those of their branches, and
  those that belong to no branch. A finding keeps its place in the run
  (`index`), which investigations are keyed by.
- **Explanation:** Claude's explanation covers every branch, so it is left
  out and can't be asked for (`AGENT_RUN_OTHER_BRANCHES`); the page says so.
  Amended by ADR-216: they can ask for one for their branches.
  They can still have Claude investigate a finding they see.
- **Investigations and follow-ups:** only for findings they see.
- **Unchanged:** the activity timeline's run line still counts the whole
  run's findings (amended by ADR-215). People with a role across the organization see the whole
  run as before.

### ADR-215 AgaaS: the activity counts a run from a person's branches — Accepted (built)

Decision (2026-12-02, with the product owner): amends ADR-214, which left
the activity timeline's run line counting the whole run. For a person
whose roles hold at branch or warehouse level, the run line of an
organization run now counts only the findings (and critical ones) and the
proposals of their branches, or of no branch, matching the run's page. The
same holds for its CSV/Excel, `agent_activity` over MCP and in Ask your
agents, and the briefing's notable events. People with a role across the
organization see the whole run's counts as before.

### ADR-216 AgaaS: an explanation of an organization run for a person's branches — Accepted (built)

Decision (2026-12-02, with the product owner): amends ADR-214, which left a
branch manager without Claude's explanation of an organization run.

- **What:** a person who sees only some branches of a run (ADR-214) can ask
  Claude to explain it from what they see: their branches' findings, figures
  and proposals, and those of no branch. Nothing of other branches is sent.
- **Who and when:** as for any explanation (ADR-141): people who may use the
  assistant, on a successful run, while the assistant is on and the monthly
  AI limit allows. Tokens are metered as usual (ADR-146). It is never
  written automatically after a run; only when asked.
- **Kept per set of branches:** in `agent_run_branch_explanations` (migration
  `20270303090000_agent_branch_explanations`), keyed to the sorted branch
  ids, so people working in the same branches share it; the latest counts.
  The run's own explanation for the whole organization is untouched.
- **Where:** the run's page ("Explain"; the page says it is for their
  branches), `explain_agent_run` and `get_agent_run` over MCP, and Ask your
  agents. The `AGENT_RUN_OTHER_BRANCHES` refusal of ADR-214 is gone.

### ADR-217 AgaaS: reminders for proposals left waiting — Accepted (built)

Decision (2026-12-02, with the product owner): proposals that nobody decides
quietly go stale; the inbox only shows them to people who look.

- **Setting:** each agent has "Remind after (hours)", `escalateAfterHours`,
  0 to 720, default 24. 0 turns reminders off for that agent.
- **Who is told:** hourly, open proposals that have waited longer than the
  hours are counted per agent, and the people who could decide at least one
  of them (the same rule as deciding, per branch or warehouse) get one in-app
  notice, "Agent proposals left waiting" (`AGENT_PROPOSALS_WAITING`), linking to
  the inbox. After twice the hours, the people who manage settings get a
  second notice that they are still undecided.
- **How often:** at most one notice per agent, stage and day (the
  organization's day). Only while Agents are switched on for the organization.
- **Nothing changes:** proposals are not decided, expired or reassigned; the
  reminder only brings them to people. No migration: the setting lives in the
  agent's settings and notification kinds are free text.

### ADR-218 AgaaS: stale proposals closed undecided — Accepted (built)

Decision (2026-12-02, with the product owner): follows ADR-217. Advice that
nobody decided for weeks is out of date, and it crowds the inbox.

- **Setting:** each agent has "Close after (days)", `expireAfterDays`, 0 to
  365, default 0 (never), so nothing changes until an organization chooses.
- **What happens:** hourly (with the ADR-217 reminders, in the same job),
  open proposals older than the days are closed with the new status
  `EXPIRED` ("Closed undecided") and `expired_at`. Nothing is carried out and
  no one is recorded as deciding; `decided_at` stays empty, so decision
  times, approval rates and rejection pauses (ADR-150, ADR-155) are not
  affected. Scheduled proposals (ADR-145) are never closed this way.
- **Afterwards:** an expired proposal doesn't block the agent: if the record
  still needs it, the next run proposes it afresh, with today's figures.
- **Where it shows:** the inbox ("Closed undecided" filter), the activity as
  "Closed undecided" by no person, the performance export (`expired`),
  `list_agent_proposals` and the activity over MCP, and Ask your agents.
- **Migration** `20270304090000_agent_proposal_expiry`: the `EXPIRED` value,
  `expired_at`, and checks that an expired proposal has `expired_at` and no
  `decided_at`.

### ADR-219 AgaaS: deciding several proposals of one kind together — Accepted (built)

Decision (2026-12-02, with the product owner): a buyer or manager facing
many proposals of the same kind (several follow-ups, a run of
non-conformances) had to decide each one alone.

- **What:** in the inbox, when two or more open proposals of a kind are
  waiting, they can be ticked and approved or rejected together, with one
  reason and note ("Decide several at once"). The same over MCP:
  `decide_agent_proposals`, up to 50 at a time.
- **Each on its own:** every proposal goes through the single decision of
  ADR-140 — the same permission check (ADR-177 and later per kind), the same
  outcome (orders, labels, holds…), audit and rejection pauses (ADR-155). It
  is not all-or-nothing: one that can't be decided (already decided, not this
  person's, the work refused) is reported and the others still go ahead.
- **Limits:** one kind per batch, so a reason and note fit them all;
  at most 50. A wrong decision, a rejection without a reason, or "Other"
  without a note is refused for the whole batch before anything is decided.
  Open proposals only on the page (scheduled ones are stopped or decided one
  by one).
- **Afterwards:** the inbox shows how many were decided and how many could
  not be. No migration.

### ADR-220 AgaaS: stopping several scheduled actions together — Accepted (built)

Decision (2026-12-03, with the product owner): follows ADR-219. When an agent
acting within its limits (ADR-145) schedules several actions that a person
wants to look at first, each had to be stopped alone; the only other way was
the kill switch for every agent.

- **What:** in the inbox, under "Scheduled by agents", when two or more
  actions are scheduled they can be ticked and stopped together ("Stop
  several at once"), of any kind. The same over MCP: `stop_agent_actions`,
  up to 50 at a time.
- **Each on its own:** every action goes through Stop as before — the same
  permission check (whoever could decide it), back to the inbox as an open
  proposal, audited as `agent.action_stopped`, counted as stopped on the
  Performance page. One that can't be stopped (already carried out or
  decided, not this person's) is reported and the others are still stopped.
- **Not the kill switch:** agents keep acting within their limits; only the
  ticked actions wait for a person. No migration.

### ADR-221 AgaaS: snoozing a proposal — Accepted (built)

Decision (2026-12-03, with the product owner): some proposals can't be
decided yet (the supplier is on holiday, the manager is waiting for a
delivery) but are still right. Leaving them waiting triggers reminders
(ADR-217) and may close them as stale (ADR-218).

- **What:** whoever could decide an open proposal can snooze it for 1, 3 or
  7 days, or wake it early ("Wake now"). Same over MCP:
  `snooze_agent_proposal` (days 0 wakes it); `list_agent_proposals` leaves
  snoozed ones out unless asked (`snoozed: true`) and returns `snoozedUntil`.
- **While snoozed:** out of the inbox's Waiting list (a "snoozed proposals"
  link lists them), the briefing and the overview; no reminders; not closed
  as stale. It can still be decided. Scheduled actions can't be snoozed
  (stop them instead).
- **Afterwards:** it comes back to Waiting by itself, and its reminder hours
  and closing days count from the end of the snooze, not from when it was
  made.
- **Record:** `snoozed_until` and `snoozed_by_user_id` on the proposal
  (migration `20270305090000_agent_proposal_snooze`); audited as
  `agent.proposal_snoozed` / `agent.proposal_woken`; snoozes show in the
  activity as "Snoozed" with the date.

### ADR-222 AgaaS: inbox filters by agent, kind and branch — Accepted (built)

Decision (2026-12-04, with the product owner): a manager with many
proposals from several agents and branches had one long list.

- **What:** the inbox can be narrowed to one agent, one kind of proposal and
  one branch, together or apart, on every status tab (and the snoozed list,
  ADR-221). A branch takes the proposals made for it and those for its
  warehouses. The same over MCP: `list_agent_proposals` takes `agent`,
  `kind` and `branchId` and returns the filters it applied.
- **Within access:** only branches the person works in (ADR-212) are offered
  or accepted; an invalid or unreachable filter is ignored, never widened.
  Filters only narrow what the person could decide already.
- **Kept:** in the link, on the status tabs, and after deciding several
  together (ADR-219) or stopping several (ADR-220), so bulk work stays on
  the same slice. "Clear filters" goes back to the whole list.
- No migration.

### ADR-223 AgaaS: the backlog in the briefing and weekly summary — Accepted (built)

Decision (2026-12-04, with the product owner): ADR-217, ADR-218 and ADR-221
let proposals be reminded, closed and snoozed, but a manager could not see
the size of the backlog at a glance.

- **What:** the agents briefing (ADR-192; Weekly page "Right now", MCP
  `agents_briefing`, Ask your agents) now says, for what the person could
  decide: how many waiting proposals are past their agent's reminder hours,
  per agent with the oldest's hours (longest-waiting first); how many are
  snoozed; and how many were closed undecided over the days asked for, per
  agent.
- **Weekly summary:** the in-app summary (ADR-153, ADR-195) adds the same
  three counts when not zero. Older summaries show as before.
- **Counted as the rules count:** an agent with reminders off (0 hours) has
  nothing overdue; a woken snooze waits afresh from its end (ADR-221).
- No migration.

### ADR-224 AgaaS: handing a proposal to a teammate — Accepted (built)

Decision (2026-12-04, with the product owner): with several people able to
decide the same proposal, nobody owned it; reminders (ADR-217) went to all
of them.

- **What:** whoever could decide an open proposal can hand it to a teammate
  who could also decide it ("Hand to" in the inbox), or back to no one. Same
  over MCP: `assign_agent_proposal` (`userId` empty takes it back);
  `list_agent_proposals` returns `assignedTo` ("you", a name or null) and
  takes `mine: true`.
- **For the teammate:** an in-app notice ("Agent proposal handed to you"),
  a "For you" badge, and the inbox filter "For me" (ADR-222). The briefing
  counts `forYou`.
- **Reminders:** a handed-on proposal reminds only that teammate at its
  agent's hours, while they can still decide it; if they can't any more, it
  reminds every decider as before. Settings managers still get the second
  reminder at twice the hours.
- **Not a lock:** anyone who could decide it still may; the decision is the
  same as before. Handing to someone who couldn't decide it is refused.
- **Record:** `assigned_to_user_id`, `assigned_by_user_id`, `assigned_at`
  (migration `20270306090000_agent_proposal_assignee`); audited as
  `agent.proposal_assigned`; shown in the activity as "Handed on".

### ADR-225 AgaaS: agent notices only in working hours — Accepted (built)

Decision (2026-12-04, with the product owner): reminders (ADR-217), health
alerts (ADR-183, ADR-211) and hand-on notices (ADR-224) went out whenever the
hourly job ran, including overnight.

- **Setting:** on the Agents page, settings managers choose the hours agent
  notices go out, from one local hour until another in the organization's
  time zone (22 until 6 wraps past midnight). "Any time" for both, the
  default, keeps today's behaviour. Migration
  `20270307090000_agent_notify_hours` (two small columns on organizations, a
  check that both or neither are set and that they differ); audited as
  `agent.notify_hours_set`.
- **Reminders and health alerts:** the hourly jobs skip the organization
  outside the hours; the first run within them sends what is due (still once
  a day per agent, issue and stage).
- **Hand-on notices:** handed on outside the hours, the notice waits as a job
  (`agents.notifyAssigned`) until they start, and is sent only if the
  proposal is still open and still with that person.
- **Not held:** the proposals, decisions and agent runs themselves; the
  weekly summary (ADR-153) and the inbox. Agents still act within their
  limits at their own hours (ADR-145).

### ADR-226 AgaaS: handing several proposals on together — Accepted (built)

Decision (2026-12-04, with the product owner): follows ADR-219 and ADR-224.
A manager sharing out a morning's proposals had to hand each one on alone.

- **What:** in "Decide several at once" (ADR-219), the decision can also be
  "Hand on to a teammate": the ticked proposals of that kind go to the chosen
  teammate together. Only teammates who could decide every open proposal of
  that kind shown are offered. Same over MCP: `assign_agent_proposals`, up
  to 50 at a time, of any kinds (`userId` empty hands them back to no one).
- **Each on its own:** every proposal goes through Hand on (ADR-224) — the
  same checks, notice (within the notice hours, ADR-225) and audit. One the
  teammate couldn't decide, or that is no longer open, is reported and the
  others still go to them. A teammate id that isn't valid refuses the whole
  batch before anything changes.
- **Afterwards:** the inbox shows how many were handed on and how many could
  not be; filters are kept (ADR-222). No migration.

### ADR-227 AgaaS: saved inbox views — Accepted (built)

Decision (2026-12-04, with the product owner): people who use the inbox
filters (ADR-222) daily set the same ones each time.

- **What:** with filters in force, a person can save them under a name
  ("Save these filters as"); saved views show above the status tabs and open
  the inbox with those filters in one click. Saving under an existing name
  replaces it; views can be removed. At most 20 per person, at least one
  filter each, names up to 40 characters.
- **Per person:** views belong to the person who saved them and are not
  shared. They keep only filters; what a view shows is worked out when it is
  opened, within the person's access then (a branch they no longer work in
  is ignored, ADR-222).
- **MCP:** `list_inbox_views` returns the names and filters, to pass to
  `list_agent_proposals`.
- **Record:** table `agent_inbox_views` (migration
  `20270308090000_agent_inbox_views`), tenant-isolated with row-level
  security like the other agent tables; removed with the user.

### ADR-228 AgaaS: who has what — Accepted (built)

Decision (2026-12-05, with the product owner): with proposals handed to
teammates (ADR-224, ADR-226), a settings manager could not see whether the
load was even or someone was falling behind.

- **What:** the Agents overview shows settings managers a "Who has what"
  card: for each teammate holding open proposals, how many were handed to
  them, how many are past their agent's reminder hours (ADR-217) and how long
  the oldest has waited, the busiest first; and how many open proposals are
  handed to no one. Snoozed proposals (ADR-221) are left out.
- **Briefing:** for settings managers, `handedOn` counts the people, the
  proposals handed to them, those past their reminder time, and those handed
  to no one. People are not named there (ADR-192); names appear only on the
  overview page, in the app.
- **Who:** settings managers only; anyone else sees nothing new. Counted
  across the organization, as settings managers see it. No migration.

### ADR-229 AgaaS: a named backup for the second reminder — Accepted (built)

Decision (2026-12-05, with the product owner): amends ADR-217. The second
reminder, at twice an agent's hours, went only to settings managers, who in
some teams are not the right second line.

- **Setting:** each agent may name a "Backup for reminders"
  (`escalateBackupUserId`), chosen from the organization's active members;
  empty (the default) keeps settings managers only. Saving a backup who is
  not an active member is refused. Set on the agent's settings, and over MCP
  (`update_agent_settings`).
- **Who is told:** at twice the hours, settings managers and the backup, as
  long as the backup could decide at least one of those proposals; otherwise
  only settings managers, so nobody is told about proposals they couldn't
  act on. Once a day per agent, within the notice hours (ADR-225), as before.
- No migration: the setting lives in the agent's settings.

### ADR-230 AgaaS: decisions made within the reminder hours — Accepted (built)

Decision (2026-12-05, with the product owner): reminders (ADR-217) and the
other inbox tools exist to get proposals decided sooner; the Performance page
showed only the median hours to a decision (ADR-150).

- **What:** per agent and month, the share of people's decisions (approved
  or rejected by a person; not follow-ups, not actions done by the agent)
  made within the agent's reminder hours: "Decided in time". Closed
  undecided (ADR-218) stays its own count next to it.
- **Timed against the hours as set now:** changing an agent's hours re-times
  its past months too; an agent with reminders off (0) has no figure ("—").
- **Where:** the Performance page, the CSV/Excel export
  (`decided_within_reminder_percent`), and `get_agent_performance` over MCP
  (`decisionsTimed`, `decidedWithinHours`). No migration.

### ADR-231 AgaaS: snoozing a proposal until a date — Accepted (built)

Decision (2026-12-05, with the product owner): amends ADR-221. Some waits
end on a known day (a supplier back from holiday, a delivery booked for the
15th), which 1, 3 or 7 days don't fit.

- **What:** besides 1, 3 or 7 days, a proposal can be snoozed until a chosen
  day ("Or until" in the inbox): it comes back at the start of that day in
  the organization's time zone. Only a day after today and at most 30 days
  ahead; a chosen day wins over the day count. Same over MCP:
  `snooze_agent_proposal` takes `until` (YYYY-MM-DD) instead of `days`.
- Everything else as ADR-221: out of the inbox, no reminders, not closed as
  stale, waits afresh after; audited, in the activity. No migration.

### ADR-232 AgaaS: one combined reminder a day — Accepted (built)

Decision (2026-12-06, with the product owner): amends ADR-217. With several
agents on, a person could get one reminder per agent and stage each day.

- **What:** each person now gets one in-app notice a day ("Agent proposals
  waiting (daily)", `AGENT_PROPOSALS_WAITING_DAILY`), linking to the inbox:
  how many proposals wait for them, from how many agents, the longest wait,
  and how many are past twice the hours. The per-agent breakdown is kept in
  the notice (`byAgent`, "KIND:stage:count") for apps reading it.
- **Who is told** is unchanged: the deciders after an agent's hours (or the
  teammate it was handed to, ADR-224), settings managers and the agent's
  backup (ADR-229) after twice that, within the notice hours (ADR-225).
- **How often:** once a day per person; a second notice the same day only
  when an agent or a stage becomes due that the first didn't include.
- Earlier per-agent reminders (`AGENT_PROPOSALS_WAITING`) stay as they were
  in people's notifications. No migration.

### ADR-233 AgaaS: reminder settings in one readable view over MCP — Accepted (built)

Decision (2026-12-06, with the product owner): the reminder rules built in
ADR-217 to ADR-232 are spread over several settings; customers' own agents
could not easily explain why someone was or wasn't reminded.

- **What:** `get_agent_settings` now gives each agent a `reminders` block:
  hours before the deciders are reminded and before the second reminder,
  days before open proposals are closed undecided (0 = never), and the
  backup for the second reminder by name (or null). It also returns the
  organization's `noticeHours` (from/until, local; null = any time).
- **Read only:** settings are still changed with `update_agent_settings`
  (and the notice hours on the Agents page), as before. Settings managers
  only, as the tool already was. No migration.

### ADR-234 The workforce plan is read from one snapshot — Accepted (built)

Decision (2026-12-06): found while fixing the recruitment browser test. The
workforce plan (HR3) reads positions, people in post and live openings in
separate queries; at the default isolation each query sees what was
committed before it, so a plan opened at the instant a hire was saved could
see the opening filled but not yet the new employee, and show one place too
many to fill until refreshed.

- `withTenantTx` takes `{ repeatableRead: true }`: the whole transaction
  reads one snapshot. A read-only transaction at this level never fails for
  it. The workforce plan uses it; other reads are unchanged.
- The plan's three queries now run one after another on the transaction's
  connection (they overlapped, which pg deprecates).
- No migration.

### ADR-235 AgaaS: reminder history per proposal — Accepted (built)

Decision (2026-12-06, with the product owner): a decider opening the inbox
could not tell whether a proposal had already been chased.

- **What:** each proposal remembers when a reminder (ADR-232) last brought it
  to people and at which stage (`last_reminded_at`, `last_reminder_stage`;
  migration `20270309090000_agent_proposal_reminded`, with a check that both
  or neither are set and the stage is 1 or 2). The inbox shows "Reminded …"
  or "Reminded twice, last …" on open proposals; `list_agent_proposals`
  returns `lastRemindedAt` and `lastReminderStage`.
- **When it moves:** only when a notice that included the proposal's agent
  was actually written; an hourly run that sends nothing new (deduplicated)
  leaves it as it was. The stage is the proposal's own, up to the stage the
  notice reached.

### ADR-236 AgaaS: pausing reminders and closing for a while — Accepted (built)

Decision (2026-12-06, with the product owner): during a holiday closure,
proposals keep aging; reminders (ADR-217, ADR-232) nag people who are away
and stale proposals (ADR-218) get closed undecided.

- **What:** settings managers can pause, on the Agents page, both the
  proposal reminders and the closing of stale proposals until the start of a
  chosen day in the organization's time zone — after today and at most 60
  days ahead — or resume them now. Migration
  `20270310090000_agent_reminders_pause` (one column on organizations);
  audited as `agent.reminders_paused` / `agent.reminders_resumed`.
- **Not paused:** proposals, agent runs, health alerts and agent actions
  (the kill switch, ADR-145, is separate). After the pause, reminders and
  closing pick up at the next hourly run.
- **MCP:** `get_agent_settings` returns `remindersPausedUntil`.

### ADR-237 AgaaS: personal opt-outs show only notices still sent — Accepted (built)

Decision (2026-12-06, with the product owner): people can already turn off
any notification kind for themselves on the Notifications page (ADR-087),
including "Agent proposals waiting (daily)" and "Agent proposal handed to
you", and sending respects it — also for hand-on notices held to the notice
hours (ADR-225). But the list still offered the per-agent reminder that
ADR-232 replaced, which nothing sends any more.

- Kinds no longer sent (`RETIRED_KINDS`; today the per-agent reminder) are
  left out of the preferences list and of saving, and still kept so earlier
  notices display as before.
- A test now proves that a personal opt-out stops the daily reminder for
  that person only. No migration.

### ADR-238 AgaaS: the Runs page as a file, counted for a person's branches — Accepted (built)

Decision (2026-12-06, with the product owner): audits need the agents' run
history as a file; and the Runs page (and `list_agent_runs` over MCP) still
counted an organization-wide run's findings and proposals across every
branch for a branch manager, and returned its summary unfiltered, unlike the
run page and the activity (ADR-214, ADR-215).

- **Export:** "CSV" and "Excel" on the Runs page, keeping its branch
  filter: start and finish time, agent, branch (for a branch's own run),
  trigger, status, findings by severity, proposals, whether only the
  person's branches are counted, and the error of a failed run; newest
  first, at most 1,000 runs. Route `/agents/runs/export` (`?format=xlsx`).
- **Counted for the person's branches:** the runs list now counts findings
  and proposals, and filters the summary's figures, for the branches the
  person works in, on the page, in the export and in `list_agent_runs`
  (which also returns `partial`). Settings managers and people with the
  whole organization see the full counts as before.
- No migration.

### ADR-239 AgaaS: snoozing several proposals together — Accepted (built)

Decision (2026-12-06, with the product owner): follows ADR-219 and ADR-221.
A person putting a batch of proposals aside (a supplier away for a week) had
to snooze each one.

- **What:** "Decide several at once" (ADR-219) gains "Snooze", for 1, 3 or 7
  days or until a chosen day (ADR-231), on the ticked proposals of that kind.
  Same over MCP: `snooze_agent_proposals`, up to 50, any kinds.
- **Each on its own:** every proposal goes through Snooze (ADR-221) — the
  same checks and audit. One that can't be snoozed (not open, not the
  person's to decide) is reported and the others are still snoozed. A wrong
  day count or a date out of range refuses the whole batch before anything
  changes.
- **Afterwards:** the inbox shows how many were snoozed and how many could
  not be; filters are kept (ADR-222). No migration.

### ADR-240 AgaaS: the inbox as a file — Accepted (built)

Decision (2026-12-06, with the product owner): reviews and audits of what
the agents proposed, and what happened to it, need the inbox as a file.

- **What:** "CSV" and "Excel" on the Agents inbox, for the view on screen —
  its status tab, the snoozed list (ADR-221) and the filters (ADR-222) —
  newest first, at most 1,000: made at, agent, kind, title, status, branch,
  hours waiting (open ones), handed to (ADR-224), snoozed until, last
  reminded and at which stage (ADR-235), decided at and rejection reason.
  Route `/agents/inbox/export` (`?format=xlsx`).
- **Within access:** only the proposals the person could decide, as on the
  page. No migration.

### ADR-241 AgaaS: the runs and inbox files over MCP — Accepted (built)

Decision (2026-12-06, with the product owner): customers' own agents doing
audits need the same files as the CSV exports on the Agents pages (ADR-238,
ADR-240).

- **What:** a read tool, `export_agent_records`, returns `what: "runs"` or
  `what: "inbox"` as CSV text (no byte-order mark, one row per line) with a
  file name and row count. Runs take a branch or "ORG"; the inbox takes its
  status, snoozed, agent, kind, branch and "mine" filters.
- **Same rows and access** as the page exports: only what the person may
  see, counted for their branches; at most 1,000 rows, newest first.
  `mcp:read` scope. No migration.

### ADR-242 Product import: everyday values and errors that say what to fix — Accepted (built)

Decision (2026-12-12, with the product owner): a customer's product file
was rejected with 796 "Select a valid option." lines, one per cell, which
said neither what was wrong nor what to use.

- **Everyday wording is read:** `type`, `lot_tracking` and `storage` match
  after trimming, upper-casing and turning spaces, hyphens, "+" and "&"
  into underscores, plus a fixed list of common words ("Raw material",
  "Finished goods", "Yes"/"No", "Lot & expiry", "Fridge", "Freezer", a few
  Arabic ones). "Yes" means LOT; expiry tracking needs LOT_AND_EXPIRY or
  wording that names expiry. Anything else is still an error, never a
  guess.
- **Errors name the value and the allowed codes:** "“Palace” is not
  allowed. Use one of: …"; an unknown unit lists the organization's unit
  codes; an empty type says it is required.
- **A summary groups the problems:** one line per column and kind with the
  row count, the first row and the values found, above the row table
  (which still shows the first 200); shown only when it groups more than
  one problem, so a single error is not repeated. Row numbers are explained (row 1 =
  line 2 in Excel). The page hint lists the allowed values.
- Same all-or-nothing import. No migration.

### ADR-243 AgaaS: a setup check per agent — Accepted (built)

Decision (2026-12-12, with the product owner): customers switch agents on
before the data is there, and learn only from a run that the agent "cannot
judge" or found nothing. A setup check says it first.

- **Where:** Agents → Setup check, for settings managers (the counts are
  organization-wide), and `get_agent_setup` over MCP (`mcp:read`).
- **What:** per agent, on or off, Ready or Needs setup, and checks, each
  with done / missing / optional, a count where counted and a link to the
  page that fixes it:
  - access: a switched-on agent's run-as person (as health alerts check,
    ADR-183); for an agent that is off, the person looking, who would switch
    it on;
  - the data it judges from, as each agent reads it: reorder levels and
    priced items from approved suppliers (replenishment), tills (daily
    close), purchase orders (invoice matching), monitoring points and lots
    with expiry dates (food safety, waste & expiry), active dishes and food
    cost targets, organization-wide or per dish (menu & margin), published
    rosters and salaries (labour vs sales), products with two priced
    approved suppliers (supplier prices), customers who agreed to offers
    (win-back), payout statements (delivery payouts), approved labels
    (allergen labels);
  - its own settings where nothing happens without them: labour targets,
    the win-back message; the agreed commission is optional;
  - the organization's Claude key, optional (explanations).
- **Ready** = every required check passes; a ready agent that is off links
  to its preview (ADR-185). Counts only; nothing is changed or stored. No
  migration.

### ADR-244 AgaaS: the setup check where agents are switched on — Accepted (built)

Decision (2026-12-13, with the product owner): the setup check (ADR-243)
is only useful if it is seen where people act, not only on its own tab.

- **Overview:** for settings managers, an agent that is not ready shows a
  "Needs setup" badge linking to the setup check.
- **Agent settings:** each card that is not ready says what it still needs
  (the missing required checks) with a link to the setup check, before
  anyone switches it on.
- **On save:** switching an agent on, or saving it while on, when it is not
  ready still saves (people may switch it on and add the data after), but
  the message names what it still needs and that its runs will report it
  cannot judge until then. Nothing is blocked.
- Same checks as ADR-243; no migration.

### ADR-245 AgaaS: what happened after an approval — Accepted (built)

Decision (2026-12-13, with the product owner): approving a proposal is not
the end of the work. People and the Performance page should see whether
the order arrived, the shipment was received, the label approved.

- **The outcome is read, not stored:** approval already keeps what it made
  or changed (the order, the orders from a reorder, the shipment, the
  label, the draft recipe version, the held shift, the non-conformance,
  the campaign, the invoice, the price date). The outcome is that
  document's state now, loaded in one query per type within the
  organization.
- **Three states:** DONE (received, approved, activated, closed, sent,
  posted, price in effect, supplier preferred), IN_PROGRESS (draft,
  waiting for approval or delivery, in transit, in review, held, open,
  price scheduled) and STOPPED (cancelled, rejected, discarded, or the
  document is gone), with a step saying which, the document's number and a
  link. Several orders from one proposal: done when all are, stopped when
  all are, otherwise the least advanced.
- **No outcome** for rejected proposals and for those that make no
  document (roster reviews, payout claims, follow-ups).
- **Where:** each approved proposal in the inbox; on the Performance page
  for settings managers, per agent, how the proposals approved in the last
  90 days ended up; `list_agent_proposals` over MCP carries `outcome`.
- No migration.

### ADR-246 AgaaS: the master data quality agent — Accepted (built)

Decision (2026-12-13, with the product owner): after imports (ADR-242) and
everyday edits, gaps in the product catalog quietly stop the other agents
and reports (no price, units that don't convert, no allergen statement).
A twelfth agent finds them.

- **Runs as** someone who keeps the catalog (`catalog.manage`). Propose
  only: it changes no product.
- **Reports** (findings, each with a count, examples and a link):
  - bought products (raw materials, packaging, consumables) with no priced
    item from an approved supplier;
  - supplier items whose unit can't be converted to the product's base
    unit (the same rule as everywhere: same unit, a product conversion, or
    the same dimension with fixed sizes; never guessed) — saving a supplier
    item already refuses this, so it finds older data or conversions
    removed since;
  - raw materials with no allergen statement at all (setting, on by
    default);
  - products without a category.
- **Proposes** a look at each group of likely duplicates (DATA_FIX, at most
  20 a run): active products whose English names, or else Arabic names,
  are the same once case, punctuation, extra spaces, Arabic diacritics and
  a plural "s" are ignored; nothing fuzzier. Whoever keeps the catalog
  merges, archives or keeps them by hand and approves when done; approving
  changes nothing. Keyed to the group's first product, so the usual pauses
  apply (ADR-155). Setting to switch it off.
- Setup check (ADR-243): needs products. Migration: the MASTER_DATA kind
  and DATA_FIX in the proposal kind check.

### ADR-247 AgaaS: decide a proposal from its notification — Accepted (built)

Decision (2026-12-13, with the product owner): a person told about one
proposal — handed to them (ADR-224) or asked about in a note (ADR-196) —
should be able to decide it where they read the notice.

- **Where:** on the Notifications page, under a notification about one
  agent proposal that is still open and that this person may decide:
  Approve (worded per kind, as in the inbox) and Reject with a reason, plus
  a link to the inbox for the details. Notifications about several
  proposals (a run's new proposals, the daily reminder) keep linking to the
  inbox.
- **Same checks:** the decision goes through the inbox's own action and
  `decideProposal`: permission and scope per kind (`mayDecide`), still
  open, rejection reasons and pauses (ADR-155), audit. A proposal decided
  meanwhile shows no buttons.
- Hand-on notices now carry the proposal (entity) like note mentions do;
  older ones without it show no buttons.
- The approve wording per kind moves to one shared list, which also gives
  data fixes (ADR-246) their own: "Done — I've merged, archived or kept
  them". No migration.

### ADR-248 AgaaS: setup and catalog gaps in the briefing and weekly summary — Accepted (built)

Decision (2026-12-13, with the product owner): owners should keep being
reminded, where they already look each week, until agents can work and the
catalog is clean.

- **Briefing** (Ask your agents, MCP `agents_briefing`, Agents → Weekly
  "Right now"): for settings managers, `needsSetup` — switched-on agents
  that are not ready (ADR-243) with the missing required checks; and, for
  settings managers and whoever may see the master data agent,
  `dataQuality` — the gaps counted by its latest successful run (no
  supplier price, units not convertible, no allergen statement, no
  category, likely duplicate groups, and their total) with the run's time.
  Agents that are off are not listed: the setup check covers them.
- **Weekly summary:** the notice adds how many switched-on agents need
  setup and the catalog gaps; a week with only those still sends the
  summary.
- Read from the existing checks and the run's stored summary; nothing new
  stored. No migration.

### ADR-249 AgaaS: reminders when an approved proposal's work is stuck — Accepted (built)

Decision (2026-12-14, with the product owner): with outcomes visible
(ADR-245), work that stalls after approval should not wait for someone to
look.

- **Stuck** = the outcome is still in progress this many days after the
  approval: 7 for drafts, reviews and approvals (order draft or awaiting
  approval, shipment not dispatched, label in review, recipe draft, till
  held, campaign draft, invoice draft), 14 for deliveries and
  investigations (order awaiting delivery or part received, shipment in
  transit, non-conformance open). A price that starts on a later date or a
  campaign scheduled is never stuck. Approvals older than 60 days are no
  longer followed.
- **Who:** the person who approved it, once per proposal and step (a later
  step that sticks is told again); settings managers if that person is no
  longer a member. An in-app notice (AGENT_OUTCOME_STUCK) linking to the
  document, which people can switch off in their notification settings.
- **When:** with the hourly agent reminders, within the organization's
  notice hours and not while reminders are paused (ADR-225, ADR-236).
- Nothing is changed. No migration.

### ADR-250 AgaaS: keep one duplicate, archive the others — Accepted (built)

Decision (2026-12-14, with the product owner): a data-fix proposal
(ADR-246) should not leave the person to archive each duplicate by hand.

- **In the inbox,** for whoever keeps the catalog: each product of the
  group with what it is still used for — stock on hand, open purchase
  orders (draft to partly received), active or draft recipes of an active
  dish, active menu items — or "not used — can be archived"; then pick the
  one to keep and "Keep this one, archive the others".
- **Only free products are archived,** through the catalog's own archive
  (its stock check and audit). Anything in use is left as it is and named
  with why, and the proposal stays open: the person moves it to the kept
  product and tries again. Nothing is moved or rewritten automatically.
- When every other product is archived, the proposal is approved with a
  note naming what was kept and archived.
- No migration.

### ADR-251 Catalog gaps in a list, and categories set in bulk — Accepted (built)

Decision (2026-12-14, with the product owner): the master data quality
agent (ADR-246) reports how many products lack something; fixing them one
product page at a time is slow.

- **Products list by gap:** a "Gap" filter on the products list — no
  category; bought (raw material, packaging, consumable) with no priced
  item from an approved supplier; raw material with no allergen
  statement — the same tests as the agent. The agent's findings link
  straight to the filtered list.
- **Category in bulk:** whoever keeps the catalog ticks products in the list
  and sets one category for them, up to 200 at a time; only active
  products of the organization, a usable category (not archived, this
  organization's), one audit event per product changed.
- Allergen statements and supplier prices stay per product (each needs its
  own source or supplier). No migration.

### ADR-252 AgaaS: what the agents found or saved — Accepted (built)

Decision (2026-12-14, with the product owner): owners want to see what the
agents are worth, from the records and without invented figures.

- **Month by month** (the organization's calendar, the last 6 on the
  Performance page, up to 24 over MCP `get_agent_value`), per agent the
  person may see and in total, the proposals approved by a person or
  carried out by an agent within its limits.
- **Valued only where the proposal records an amount:** credit notes
  requested from suppliers (invoice matching), payouts claimed from
  delivery platforms, and the value of stock moved before it expired
  (waste & expiry). Summed per currency, never across currencies, with
  decimals; "requested" and "claimed" are not "received".
- **Counted, not valued:** cheaper suppliers made preferred, dish prices
  back on target, cheaper ingredient swaps, win-back campaigns drafted. They
  save per unit or per portion and nothing recorded says how many will be
  bought or sold, so any total would be invented.
- Read only. No migration.

### ADR-253 AgaaS: the people compliance agent — Accepted (built)

Decision (2026-12-14, with the product owner): expired iqamas, work permits
and health certificates are a legal and food-safety risk that HR should
not find out about late. A thirteenth agent watches them.

- **Runs as** someone with `hr.view`; propose only; it changes no record.
- **Reports:** employee documents (employees active or on leave) whose
  expiry date has passed, and those expiring within its days (30 by
  default, 1 to 90); and, when that person also sees training (setting, on
  by default), required trainings expired, expiring or overdue, from the
  training compliance matrix. Findings name employee numbers only.
- **Proposes** one follow-up per employee (FOLLOW_UP, at most 20 a run,
  most urgent first), with the next steps in English and Arabic ("Renew
  the iqama (expired 2026-12-01). Book the required training …"), keyed to
  the employee so only one is open at a time; decided by whoever could run
  the agent or manages settings, as other follow-ups (ADR-149).
- Probation ends are not checked: the employee record has no probation
  date. Setup check (ADR-243): needs employees; documents with expiry
  dates optional. Migration: the PEOPLE_COMPLIANCE agent kind.

### ADR-254 AgaaS: how the demand forecasts held up — Accepted (built)

Decision (2026-12-14, with the product owner): ordering by forecast
(ADR-120) is only as good as the forecast; the replenishment agent should
say where it is not, and where it would be.

- **From the plan's own back-test**, not stored forecasts: each product's
  one-day-ahead forecasts over the last 14 days against what was used
  (WAPE, absolute errors over actual demand), as the reorder plan already
  computes it to pick a method. Nothing new is stored or guessed.
- **Reports** in every replenishment run, per warehouse and product:
  forecasts off by more than its limit (50% by default, 0 switches the
  check off) — a warning when the agent orders by forecast ("order these by
  min/max levels"), a note when on min/max; on min/max, products whose
  forecasts held within 20%, which could be ordered by forecast; on
  forecast, products with too little history (fewer than 28 days).
- Findings only; it changes no reorder rule or basis. No migration.

### ADR-255 AgaaS: the weekly agent summary by email, ready for a provider — Accepted (built)

Decision (2026-12-14, with the product owner): owners want the weekly agent
summary in their inbox. No email provider is chosen yet (Q-10), so
everything but the sending is built now.

- **Opt-in per person:** under Notifications, "Also by email" for the
  weekly agent summary, off by default and kept apart from the in-app
  choice (a new `email` flag on notification preferences). Only kinds made
  for email are offered; the page says email is sent once a provider is
  connected.
- **The email:** the same words as the in-app summary, in the person's
  language (Arabic right to left), with a link to Agents → Weekly for that
  week; figures only, no proposal titles or names.
- **Sending:** one small transport (`src/server/email/transport.ts`). None
  is set, so nothing is sent and the summary stays in the app. Connecting
  a provider later means setting that transport after testing it with a
  real account (ADR-048). When one is set, the summary is emailed once a
  week: with the in-app notice when it is new, or once per run for people
  who turned the in-app notice off (the job is queued once a week per
  organization). A failed email is logged; the in-app notice stands.
- Migration: `notification_preferences.email` (false by default).

### ADR-256 AgaaS: a time budget for each agent run — Accepted (built)

Decision (2026-12-14, with the product owner): one slow run (a very large
catalog, a slow query) must not hold the job runner for everyone.

- **Five minutes** per run. Runs already count their steps (each query or
  service call); past the budget, the next step stops the run, which is
  recorded as failed: "The run took longer than 5 minutes and was
  stopped". Health alerts (ADR-183) count it like any failure; it is not
  retried automatically (a retry would most likely run out of time again).
- **Nothing half-done:** a run that has already written something (the
  replenishment agent in draft mode creating purchase orders) is let
  finish, so no draft is left without its proposal. Other agents write only
  after their work, when the run is saved.
- Previews (ADR-185) have no budget. No migration.

### ADR-257 AgaaS: how long agent history is kept — Accepted (built)

Decision (2026-12-14, with the product owner): agent runs, findings and
proposals accumulate every day; an organization should be able to keep
them for a set time rather than forever.

- **A setting** on the Agents page for settings managers: keep everything
  (the default) or 6, 12, 24, 36, 60 or 120 months. Audited.
- **Each night, as the system,** runs started before the cut-off are
  removed with their proposals, notes, dropped lines, investigations and
  branch explanations, but only when every proposal of the run is decided
  or closed: a run with something still open or scheduled is kept. Batches
  of 200 runs.
- **The audit log is kept in full;** one audit event per organization says
  how many runs and proposals were removed and up to which day.
  Performance and value reports reach back only as far as the history kept.
- Migration: `organizations.agent_retention_months` (null, or 6 to 120).

### ADR-258 AgaaS: what the agents found or saved, by branch — Accepted (built)

Decision (2026-12-14, with the product owner): owners compare branches; a
branch manager should see their own figures, not the whole organization's.

- **Each month splits by branch:** a proposal's branch is its own, or its
  warehouse's; proposals for the whole organization (invoice credits,
  payout claims, supplier switches) are listed on their own as
  organization-wide. On the Performance page under "By branch" when there
  is more than one group; over MCP as `byBranch`.
- **A person who works in some branches** (ADR-212) sees only those
  branches' proposals, in the totals as well; organization-wide ones are
  left out for them.
- No migration.

### ADR-259 AgaaS: proposal kinds and follow-up templates over MCP — Accepted (built)

Decision (2026-12-14, with the product owner): customers' own agents
explain proposals to people and suggest next steps (ADR-184); they should
not guess what a proposal does, and their follow-ups should be valid the
first time.

- **A read tool, `get_proposal_templates`** (`mcp:read`): every proposal
  kind with the agents that make it, who decides it, what approving it
  does and whether the agent may carry it out by itself within limits;
  and how to call `propose_follow_up` — step kinds, fields with their
  limits, three examples and the five open per run.
- **With a run** the person may see, also how many outside follow-ups are
  open on it, how many more it takes and whether this person may add one.
  A run they may not see is not found.
- The catalog is fixed app facts (`src/modules/agents/proposal-catalog.ts`);
  a unit test checks it lists exactly the kinds someone may decide.
- No migration.

### ADR-260 AgaaS: what changed since the previous run — Accepted (built)

Decision (2026-12-14, with the product owner): people reading a run every
day want to know what is new, not re-read what they saw yesterday.

- **The previous run** is the last successful run of the same agent for
  the same scope — the same branch for a branch's own run (ADR-208), the
  whole organization otherwise. Failed runs are skipped.
- **The same finding** has the same code, branch and link; its figures may
  differ. Repeated identical findings are matched one for one.
- **On the run page:** new findings carry a "New" badge, and a "Since the
  previous run" card counts new, still there and gone, links to the
  previous run and lists the findings gone since. The first run says there
  is nothing to compare.
- **Both runs as the person sees them** (ADR-214): a branch manager
  compares only their branches' findings.
- **Over MCP,** `get_agent_run` adds `sinceLastRun` (previous run, indexes
  of new and still-there findings, the findings gone).
- No migration.

### ADR-261 AgaaS: monthly value targets — Accepted (built)

Decision (2026-12-14, with the product owner): owners want to say what the
agents should bring in a month and see, during the month, whether they are
on the way.

- **For the agents whose proposals carry money** (ADR-252): invoice
  matching (credits requested), delivery payouts (payouts claimed) and
  waste & expiry (stock saved). Other agents only count, so a money target
  would mean nothing.
- **Table `agent_value_targets`** (migration
  `20270315090000_agent_value_targets`): one row per organization and
  agent, `monthly_amount NUMERIC(14,2) > 0` and the base currency when it
  was set; row-level security. Settings managers set or clear them on the
  Performance page; audited as `agent.value_targets_set`.
- **Progress** for the organization's current month: only amounts in the
  target's currency count; the percent is rounded down and may pass 100.
  Targets are for the whole organization, so a person who works in some
  branches does not see them.
- **Shown** on the Performance page (with a progress bar), in the weekly
  summary ("monthly targets reached so far: 1 of 2") and over MCP in
  `get_agent_value` as `targets`.

### ADR-262 AgaaS: the energy & utilities agent — Accepted (built)

Decision (2026-12-14, with the product owner): after food and labour,
energy is a restaurant's largest cost it can still influence; customers
already record utility bills as expenses (ADR-109) and budget them
(ADR-110).

- **What it reads:** for the organization's last full month, per branch
  the person sees expenses for, posted expenses in categories of the
  UTILITIES group (net of tax) and POS net sales of paid orders, in the
  branch's company currency, plus the three months before and the month's
  UTILITIES budget line.
- **What it reports** (`UTILITIES_*` findings): a share of sales above
  its limit (default 6 %); a rise of at least its percent (default 20 %)
  above the average of the earlier months with bills — at least two —
  beyond the growth in sales; more than the budget; sales with no bills
  recorded; no Utilities category at all.
- **What it proposes:** one follow-up per branch (`FOLLOW_UP`, step CHECK,
  in English and Arabic, with the figures and what to check), keyed to the
  branch so it is not proposed again while open. Suggest only: energy use
  is changed by people on site. It changes no record.
- **Runs as** someone with expenses view and POS view. Setup check: utility
  bills recorded and tills. Migration `20270316090000_utilities_agent`
  adds the kind.

### ADR-263 AgaaS: value targets by branch — Accepted (built)

Decision (2026-12-14, with the product owner): owners want each branch to
see its part of the monthly targets (ADR-261). Only stock saved is recorded
per branch (ADR-258); invoice credits and payout claims belong to the whole
organization. The owner chose to split the organization's targets by sales
rather than set separate branch targets.

- **A branch's share** of a target = the target × its share of the
  month's POS net sales of paid orders so far, among active branches whose
  company currency is the target's; shares are rounded to cents and add up
  to the target exactly. It is labelled an estimate. Branches without sales
  this month get no share; with no sales at all, there is no split.
- **Achieved by branch** only where the amount is recorded per branch
  (stock saved); for credits and payout claims a branch sees its estimated
  share alone.
- **Who sees what:** those who see the whole organization get its figures
  and every branch's share; a person who works in some branches gets only
  their branches' shares (and so their share of the organization's sales),
  not the organization's figures. The weekly summary counts the
  organization's targets only.
- **Shown** on the Performance page under each target ("By branch") and
  over MCP in `get_agent_value` as `targets[].byBranch`.
- No migration.

### ADR-264 AgaaS: the agent changelog over MCP — Accepted (built)

Decision (2026-12-14, with the product owner): when an agent starts
behaving differently, customers' own agents (and the people they help)
should be able to see what was changed, when and by whom, without reading
the raw audit log.

- **Saving an agent records each changed field** in its `agent.updated`
  audit event as `changes.changed` ({ from, to }): enabled, autonomy, run
  hour, days and extra hours and every setting, compared as JSON against
  the stored settings read with their defaults.
- **A read tool, `get_agent_changelog`** (`mcp:read`, for settings
  managers as the Agents page is): the last 1–90 days (30), newest first, at
  most 200 entries, of setup changes — settings saved, trust raised or
  lowered, actions and reminders paused or resumed, notice hours, note
  templates, the agents' week, history kept and purged, value targets;
  optionally one agent's only. Each entry: when, what, which agent (or the
  whole organization), who by name (null for a scheduled job) and via MCP
  when so.
- **People by name, never by ID:** user IDs under keys naming a person
  (…UserId, runAs) become names, or "a former member".
- No migration. Events saved before this change have no field list.

### ADR-265 AgaaS: agent changes in the app — Accepted (built)

Decision (2026-12-14, with the product owner): the changelog outside
agents read over MCP (ADR-264) should be on the Agents pages too, so the
people who set agents up can see what changed without an outside agent.

- **A "Changes" tab** (Agents → Changes), for settings managers as the
  Agents page is: the changelog of the last 7, 30 or 90 days, all agents or
  one, newest first — when, which agent (or all agents), what kind of
  change, what changed and who did it (a scheduled job when no person did;
  "MCP" when made through it).
- **What changed:** for a save, each changed field with its old and new
  value (and who the agent runs as when that was set); for other changes,
  the facts the audit records. Values are written short: empty as "—",
  yes/no, lists joined, longer values cut at 120 characters. People appear
  by name, never by ID.
- Saves made before ADR-264 show no field list. No migration.

### ADR-266 AgaaS: undo a settings change — Accepted (built)

Decision (2026-12-15, with the product owner): seeing what changed
(ADR-265) should come with putting it back, without retyping the old values.

- **Undo on Agents → Changes,** for settings managers, on each save that
  recorded its fields (ADR-264), after a confirmation.
- **What it does:** every field that save changed goes back to its earlier
  value; everything else stays as it is now. It is a new save through the
  normal agent save, with all its checks (a backup must still be a member,
  switching on needs someone who can do the agent's work), recorded as
  `agent.updated` with `undoOf` (the undone change) and shown as "Undo of an
  earlier change". Whoever undoes a switch-on lends the agent their access,
  as with any save.
- **Never over a later decision:** if any of those fields was changed again
  since, nothing is changed and the person is told to undo the later change
  first (`AGENT_CHANGED_SINCE`).
- Not offered over MCP. No migration.

### ADR-267 AgaaS: setup changes in the weekly summary — Accepted (built)

Decision (2026-12-15, with the product owner): owners reading the weekly
summary should notice when the agents' setup was changed that week, so a
change in what the agents did can be traced to it.

- **Counted:** the changes on Agents → Changes (ADR-265) made in the week
  of the organization's calendar, in its time zone — saves, undos, trust,
  pauses, notice hours, templates, the agents' week, history kept, targets.
  Purges by the retention job are left out.
- **For settings managers only,** as the Changes page is; others get
  nothing. In the weekly summary (in the app and by email) as "; 3 changes
  to the agents' setup"; on the Weekly page as a link to Changes over the
  shortest period that reaches that week.
- Older summaries without the count show none. No migration.

### ADR-268 AgaaS: utilities by meter readings — Accepted (built)

Decision (2026-12-15, with the product owner): bills come monthly and late;
a meter read every week shows a leak, a fridge left open or equipment left
on within days.

- **Finance → Meter readings:** electricity, water or gas meter readings
  per branch and day (`NUMERIC(20,3)`, one per branch, meter and day; never
  in the future; a note). Migration `20270317090000_utility_meter_readings`
  adds `utility_meter_readings` with row-level security. Recording and
  deleting a wrong reading need expenses manage at the branch, viewing
  expenses view there; both audited. The last 120 days are shown and used.
- **What the agent works out:** use per day between consecutive readings
  of each meter. A reading below the one before (a new meter, a reset, a
  typing error) starts again and is reported (`METER_READING_LOWER`).
- **A jump** (`METER_SPIKE`): the latest interval's use per day at least the
  agent's percent (default 30, 0 skips meters) above the average of the up
  to four intervals before it — at least two — beyond the growth in POS
  sales per day over the same intervals where sales are known.
- **The branch's follow-up** (ADR-262) also covers a meter jump, so a
  branch with only a jump gets one too. Setup check: meter readings
  (optional).

### ADR-269 Theoretical against actual usage — Accepted (built)

Decision (2026-12-15, with the product owner): the parked "theoretical vs
actual usage report" is wanted. Per product, per warehouse, for a chosen
period; it is the food-cost control that closes the loop between recipes,
sales, waste and counts.

- **Theoretical use:** what sales used by recipe (POS sales and sales
  imports), production used, and customer deliveries took, from the stock
  ledger, plus POS sales the stock could not cover that are still open
  shortfalls (ADR-059; quantity only, no value yet).
- **Actual use** = theoretical + recorded waste (write-offs, including food
  prepared and not sold) + **unexplained loss**: count differences (a count
  below the system is a loss) and manual adjustments. **Variance** = actual −
  theoretical, also as a percent of theoretical. Reversals count with the
  movement they reverse; the day is the warehouse branch's local day.
- **Flags:** variance above 5 %; used but not counted in the period (an
  unexplained loss only shows at a count, so the variance may be
  understated); more found than expected (often a missed receipt or a
  recipe that uses too much). Rows are sorted by unexplained loss in money.
- **Values** in each warehouse's company currency, converted into the
  report currency at the period's average rate, as the stock report
  (ADR-106); a missing rate is named and left out. Needs
  `inventory.valuation.view` at the warehouse. Reports → Usage, with CSV and
  Excel. Not yet over MCP or in the assistant. No migration.

### ADR-270 Food cost per dish at the time of sale — Accepted (built)

Decision (2026-12-15, with the product owner): menu engineering (ADR-107)
priced every unit sold at today's standard cost, left out the ingredients
of options and could not cost combos, so dish margins were wrong exactly
for the dishes that change most.

- **Each POS line records its cost when it is sold** (migration
  `20270318090000_pos_line_cost`, `pos_order_lines.cost_amount
NUMERIC(19,4)`): what that line uses — its recipe exploded, its product,
  its options' ingredients and, for a combo, its items — at the selling
  warehouse's average cost at that moment, before the sale's own stock
  moves. Null when a product it uses has no cost yet. Like the rest of a
  sold line, it never changes afterwards (the existing database trigger).
  Each recipe is loaded once per order for both the stock and the costs.
- **Menu engineering** uses the recorded cost (scaled to the quantity kept
  after refunds) and today's standard cost only for units sold before
  costs were recorded or without one. Combos are now costed and classified
  when their lines carry a cost. Per item it shows what share of units was
  costed today; the CSV adds "costed at sale %". An incomplete recipe or a
  cost gap counts only when units were costed today.
- Orders from delivery platforms and from checks go through the same till
  path, so they record their line cost too. Sales imports are not POS lines
  and are not part of menu engineering; other reports keep their own basis.

### ADR-271 AgaaS: the usage variance agent — Accepted (built)

Decision (2026-12-15, with the product owner): the usage report (ADR-269)
shows where stock goes missing, but only to someone who opens it; an agent
should read it every day and put the warehouses that need a recount in the
inbox.

- **What it reads:** the usage report as its person sees it, over the last
  days ending yesterday (default 7, 1–31), so it needs stock valuation view.
- **What it reports,** per warehouse (`USAGE_*` findings): products that
  lost more than its percent of their recipe use (default 10 %) and at
  least its minimum value (default 0) without a reason, with the money
  lost; products used but not counted in the period (a loss would not
  show); stock found beyond what was expected; currencies without a rate.
- **What it proposes:** one follow-up per warehouse (`FOLLOW_UP`, step
  CHECK, in English and Arabic) when money went missing or more was found
  than expected — which products to recount, and to check storage,
  portioning, recipes and unrecorded receipts — keyed to the warehouse so
  it is not proposed again while open. Uncounted use alone only reports.
  Suggest only; it changes no record.
- Setup check: products and posted stock counts. Migration
  `20270319090000_usage_variance_agent` adds the kind.

### ADR-272 Import templates with directions — Accepted (built)

Decision (2026-12-16, with the product owner): every template people fill in
to upload data should carry its own directions, so a file can be prepared
without the help pages. A CSV holds one sheet only, so the templates become
Excel workbooks.

- **Every upload template** — products, opening balances, categories,
  nutrition links, sales, delivery payouts — downloads as an `.xlsx` with a
  **Data** sheet (the columns and an example, every cell kept as text so
  Excel does not change codes, dates or leading zeros) and a **Directions**
  sheet: what the import does, the common rules (keep the first row, delete
  the examples, all-or-nothing, the row limit) and, per column, whether it
  is required and what to enter, in English and Arabic. The texts live in
  `src/modules/imports/templates.ts`; a unit test checks they explain
  exactly the template's columns.
- **Every import accepts the workbook** as well as CSV (the card settlement
  upload too): the Data sheet is read — or the first sheet when there is
  none — dates as YYYY-MM-DD, formulas as their result, empty rows at the
  end dropped — and then checked exactly like a CSV. An unreadable workbook
  is refused with a message.
- **The plain CSV template stays** (`?format=csv`), linked as "or plain CSV"
  next to each template link. No migration.

### ADR-273 Supplier invoice from a photo — Accepted (built)

Decision (2026-12-16, with the product owner): typing supplier invoices is
the most frequent manual entry in a restaurant; let people photograph the
invoice and have it read for them, without giving up the 3-way match.

- **Where:** a "Read from a photo" card on New invoice (`invoices.manage`).
  A JPEG, PNG, WebP or PDF of at most 3 MB; on a phone the picker offers the
  camera. The supplier may be chosen, or left to be recognised from the
  document: by tax number first (digits only), then by a clearly most
  similar name in English or Arabic; otherwise the person is asked to
  choose it.
- **Reading:** Claude, through the organization's own connection (ADR-122)
  and only while it is switched on, within the monthly AI limit (ADR-146),
  with the tokens metered. One request with the image (or the PDF as a
  document) and a JSON schema for the reply (structured outputs): supplier,
  tax number, invoice number, dates, currency, totals and the lines (goods
  or charge, item code, quantity, unit, unit price, amount, VAT rate). The
  prompt says to copy what is printed and return null rather than guess,
  and that text on the document is data. Every value is checked again in
  code: numbers (Arabic-Indic digits too), dates, currency codes, lengths.
  The file is size- and type-checked and virus-scanned (ADR-051, ADR-055)
  before it is sent.
- **The draft:** made through the ordinary invoice service, so numbering,
  the duplicate-number rule, the due date from payment terms and the
  company rules all apply; a missing date is today, a missing total is 0
  (the total check then shows it). No invoice number read: refused, enter
  it by hand. The photo is stored as the invoice's attachment.
- **Lines:** each goods line is matched to this supplier's received lines
  still to invoice (same company and currency) by the supplier's item code
  or the SKU, else by name (shared words ≥ 60 %, a unique best). Its
  quantity is spread over that product's receipt lines oldest first; any
  excess goes on the last one so the 3-way match shows a quantity variance.
  Another unit than received, no quantity or no price, an ambiguous or
  unknown product, or nothing left to invoice: not added, with the reason.
  Charges (delivery, service, discounts) are listed, not added — their VAT
  treatment is for the person. Lines go through `addGoodsLine`, so the price
  tolerance and exception approval of ADR-038 are unchanged.
- **Kept:** `supplier_invoice_captures` — the header and lines as read, each
  line's outcome, the model and tokens — shown on the invoice as "Read from
  the photo" beside the photo link. Nothing is posted automatically.

### ADR-274 Supplier price lists by upload — Accepted (built)

Decision (2026-12-16, with the product owner): suppliers send price lists as
spreadsheets; keying them in product by product on each supplier page is the
slowest part of purchasing set-up and of keeping prices current.

- **The file** (template with Directions, ADR-272): `supplier_code`, `sku`,
  `purchase_unit`, `price` (required); `supplier_sku`, `lead_time_days`,
  `min_order_quantity`, `preferred` (optional). One row per supplier and
  product; prices per purchase unit, in the supplier's currency, before VAT.
- **Updates, unlike the product import:** a row for a product the supplier
  already sells (archived links included, which come back) updates it — a
  price list is a change by nature. An empty optional cell keeps the current
  value; the price is always required. `lastPriceAt` moves only when the
  price changes.
- **Checked like the supplier page:** the same schema; the purchase unit must
  convert to the product's stock unit; unknown supplier or SKU, duplicate
  supplier + SKU in the file, an unknown `preferred` value are row errors.
  `preferred = yes` follows ADR-181: only an approved supplier, one per
  product (two in one file is an error), and the product's other suppliers
  stop being preferred. All-or-nothing, as every import.
- **Where:** Catalog → Import (and a link on Suppliers), for
  `suppliers.manage` with `catalog.view`. Audited as one
  `supplier.price_list_imported` entry with counts. No migration.

### ADR-275 Recipes by upload — Accepted (built)

Decision (2026-12-16, with the product owner): entering recipes one ingredient
at a time is the slowest part of onboarding, and food cost, usage and labels
all depend on them.

- **The file** (template with Directions, ADR-272): one row per ingredient
  line. The recipe's own fields — `recipe_name`, `recipe_name_ar`, `type`
  (DISH or PREPARATION; Dish/Prep and Arabic words work), `yield_quantity`,
  `yield_unit`, `portions` (dishes), `status` — on its first row; later rows
  may leave them empty or repeat them exactly (a different value is an
  error). Lines: `ingredient` (a product SKU or a preparation's recipe code),
  `ingredient_type` (PRODUCT or RECIPE, only when a SKU and a code clash),
  `quantity`, `unit`, `waste_percent`, `note`.
- **New recipes only:** an existing code is an error, as with products —
  changing a recipe is a new version on its page (ADR-030).
- **Same rules as the recipe pages:** the yield unit must be of fixed size;
  product units must convert to the stock unit and preparation units to its
  yield unit; only preparations (not archived) are sub-recipes; no circles,
  within the file or through it. Preparations defined in the same file can be
  used, and are created and activated first (dependency order).
- **Activated by default:** each recipe is activated with its cost snapshot
  through the ordinary activation; `status = DRAFT` keeps it a draft to
  review. An active recipe may not use a preparation left as a draft in the
  same file. All-or-nothing: an activation failure rolls back the whole file.
- **Where:** Catalog → Import (and a link on Recipes), for `recipes.manage`.
  Audited as one `recipe.imported` entry with counts. No migration.

### ADR-276 Stock counts from a sheet or a photo — Accepted (built)

Decision (2026-12-16, with the product owner): counts are often done on paper
and typed in afterwards; let the paper (or a tablet spreadsheet) go straight
into the count.

- **The count sheet:** each open count downloads its own workbook (ADR-272):
  `sku`, `product` (ignored on upload), `lot_code`, `expires_on`,
  `location_code`, `unit`, `counted_quantity`, one row per count line, with
  Directions in English and Arabic. The system quantity is not on it, so the
  count stays a count.
- **Upload (all-or-nothing):** rows match the count's lines by SKU, then lot
  and location when given; rows for the same line add up (counted on two
  shelves); another unit is converted to the stock unit; an empty quantity
  means not counted. An item not on the sheet is added, with the same lot
  rules as "Add item". A counted quantity replaces what was entered, and the
  system quantity is refreshed as on the count page. Anything made on the way
  (a new lot) is rolled back when any row is wrong.
- **Photo:** a photo or PDF of a filled sheet or a handwritten list is read by
  Claude (ADR-273's connection, limit, metering and file checks; the shared
  reader `assistant/documents.ts`). It returns only legible counted rows,
  never estimates. Rows are matched like a file — by SKU, else by a clearly
  most similar name among the count's items — and those that match are filled
  in; the rest are listed for the person to enter (a photo cannot be fixed and
  uploaded again, so it is not all-or-nothing). The photo is kept on the count.
- Nothing is submitted: the person checks the lines and submits as usual
  (ADR-049 approvals unchanged). Needs `inventory.count` at the warehouse.
  No migration.

### ADR-277 Menu items and prices by upload — Accepted (built)

Decision (2026-12-16, with the product owner): setting up a menu item by item,
then its prices channel by channel and branch by branch, is slow for a new
customer or a new branch, and price changes come as spreadsheets.

- **The file** (template with Directions, ADR-272): one row per item, or per
  item and branch. `item_code`, `name`, `name_ar`, `category` (by name), a
  dish's `recipe_code` or a product's `sku` (+ `product_quantity`),
  `barcode`, `tax_code`; then `branch_code` (empty = all branches),
  `price_dine_in`, `price_takeaway`, `price_delivery`, `effective_from`
  (empty = today).
- **New items only are created**, through the same checks as the item page
  (`checkMenuItemLinks`: dish recipes only, active products, tax code,
  barcode rules of ADR-133); a category not there yet is added. An existing
  `item_code` only adds prices — its other columns must be empty, so an
  import never changes an item. Combos are not imported.
- **Prices** stay dated and append-only (ADR-058): one row per channel with a
  value, entered as the tax settings say (incl. VAT or not). A price already
  starting that day for the item, channel and branch, or twice in the file,
  is an error; so is a barcode already on another item.
- All-or-nothing (categories made on the way are rolled back). Catalog →
  Import and a link on Menu, for `menu.manage`. No migration.

### ADR-278 Employees by upload — Accepted (built)

Decision (2026-12-16, with the product owner): taking on HR for an existing
team means entering everyone at once.

- **The file** (template with Directions, ADR-272): `number` (empty = the next
  number), `first_name`, `last_name`, `name_ar`, `job_title`, `branch_code`,
  `department_code`, `manager_number`, `employment_type` (codes or everyday
  words in English or Arabic), `hire_date`, `email`, `phone`, `nationality`,
  `national_id`.
- **New employees only:** a number already used (or twice in the file) is an
  error, so an import never changes a person's record. Each row is checked
  with the employee page's own schema and needs `hr.manage` at its branch.
- **Managers** may be existing (not terminated) employees or rows in the same
  file; those are linked after everyone is created, and circles within the
  file are refused.
- Created through `createEmployeeInTx` in one transaction: all-or-nothing.
  Salaries, bank accounts and app accounts are not imported (ADR-131): they
  keep their own pages and rights. The audit keeps the count only; personal
  identifiers are never written to it. No migration.
- **Also:** imports now undo the formula guard of our own CSVs (a leading `'`
  before `= + - @`, ADR-089), so "+9665…" in a template or export comes back
  as typed; template workbooks show such values without it.

### ADR-279 Business customers and guests by upload — Accepted (built)

Decision (2026-12-16, with the product owner): customer lists come over from
the previous system at go-live.

- **Business customers** (`b2b.manage`): `code`, `name`, `name_ar`,
  `vat_number`, `cr_number`, `email`, `phone`, the e-invoice address
  (`street`, `building_number`, `district`, `city`, `postal_code`,
  `country_code`, ADR-072), `payment_terms_days` and `currency` (ADR-054).
  Checked with the customer page's own schema; a Saudi postal code must be 5
  digits. New codes only.
- **Guests** (`customers.manage`, ADR-068): `name`, `phone` (made E.164; a
  Saudi 05… mobile works), `email`, `marketing_consent` (yes/no). A phone
  already on file or twice in the file is an error. Consent (PDPL) is recorded
  only where the file says yes, with the time of the import; the audit keeps
  counts, never personal data.
- Both all-or-nothing, never changing an existing record; on Catalog → Import
  with links from B2B → Customers and Customers. No migration.

### ADR-280 Set-up lists by upload — Accepted (built)

Decision (2026-12-17, with the product owner): the remaining one-off lists a
new organization keys in before go-live get the same upload as the rest
(ADR-272 templates with Directions, all-or-nothing).

- **Suppliers** (`suppliers.manage`): code, names, VAT number, contact, email,
  phone, address, payment terms, lead time, currency — the supplier page's
  schema. They take the organization's approval rule (ADR-091): pending, with
  the approvers notified, when approval is required.
- **Warehouses** (`warehouses.manage` at the branch): branch code, code, name,
  type. **Storage locations** (`warehouses.manage` at the warehouse):
  warehouse code, code, name, temperature zone (Dry/Fridge/Freezer work),
  use zone (ADR-101, default STORAGE).
- **Equipment** (`foodsafety.manage` at the branch): branch code, code, name,
  type, serial number, location, calibration and maintenance intervals — the
  register's schema. Checkpoint links stay on the equipment page.
- **Minimum and maximum stock** (`purchasing.manage` at the warehouse, with
  `catalog.view`): warehouse code, SKU, unit (converted to the stock unit),
  min, max (max ≥ min). Unlike the rest, a level already set is replaced, as
  the reorder page does.
- New codes only elsewhere; a code taken or repeated in the file is an
  error. Rows are checked against the person's right at each branch or
  warehouse. One `*.imported` audit entry with the count per file. On Catalog
  → Import, linked from Suppliers, Warehouses, Equipment and Reorder. No
  migration.

### ADR-281 Temperature logs by upload and from a photo — Accepted (built)

Decision (2026-12-17, with the product owner): kitchens keep paper
temperature logs, and digital loggers export CSV; both should reach the
food-safety records without retyping, without weakening them as evidence.

- **Upload** (template with Directions, ADR-272): `branch_code`,
  `checkpoint_code`, `date`, `time` (branch time), `value_celsius` (one
  decimal), `corrective_note`, `note`. Each reading is recorded through the
  same service as one recorded by hand (`addRecordInTx`): the checkpoint's
  limits copied, out of range needs the action taken and opens a
  non-conformance (ADR-035, HACCP deviations ADR-096). `recordedAt` is the
  time read from the file — never in the future, at most 31 days back — and
  the audit marks the source as a paper log. Needs `foodsafety.record` at
  each row's branch. All-or-nothing.
- **Photo:** never recorded directly. Claude (ADR-273's connection, limit,
  metering, file checks) reads the readings of one branch's paper log —
  legible values only, Celsius only, never estimates — into the upload file:
  checkpoints matched by code or a clearly most similar name, anything else
  left as written so the upload names it. The workbook downloads for the
  person to check against the paper, correct and upload; the person who
  uploads it records it.
- On Catalog → Import (linked from Food safety → Records). No migration.

### ADR-282 A printed menu from a photo — Accepted (built)

Decision (2026-12-17, with the product owner): a new customer's menu usually
exists only on paper or a board.

- Claude (ADR-273's connection, limit, metering, file checks) reads the
  items: category, English and Arabic names, price, and separate takeaway
  and delivery prices only when printed (otherwise the dine-in price is used
  for all three). Sizes priced separately become separate items. Never
  guesses a price.
- The app writes them into the menu upload file of ADR-277: a new item code
  from the name (unique, not used on the menu), and the dish recipe — or else
  the product — filled in where one clearly matches by name (shared words ≥
  60 %, a unique best). Items with no match stay without one, so the upload
  flags them for the person to complete.
- Nothing is added: the workbook downloads, and the person completes and
  uploads it, where every rule of ADR-277 applies. Needs `menu.manage`; on
  Catalog → Import under the menu upload. No migration.

### ADR-283 The go-live readiness agent — Accepted (built)

Decision (2026-12-17, with the product owner): with an upload for every
set-up list (ADR-272–282), a new organization needs to know what is still
missing and where to fill it, without a consultant walking it through.

- **A new agent kind, GO_LIVE** (SUGGEST only; runs as someone with
  `org.settings.manage`). Every run checks the steps in order: branches,
  warehouses, products, suppliers, supplier prices (done when at least 80 %
  of bought products — raw materials, packaging, consumables — have a price
  from an approved supplier), opening stock, active dish recipes, menu items
  with a price, minimum/maximum stock, and, as chosen in its settings,
  employees (default on), food-safety checkpoints (default on) and business
  customers (default off).
- **Findings:** the progress ("n of m steps done"), then one warning per
  missing step with a link to its upload form on Catalog → Import (or the
  page, for branches and checkpoints). All done: "Set-up complete", with the
  hint to switch the agent off.
- **One follow-up at a time** for the organization (entity `go_live`) with
  the next three steps in English and Arabic; approving it records that a
  person takes them on. It changes no record.
- Needs no data to run — it is what tells an empty organization what to do —
  so the setup check shows it ready from the start ("1 of 16 are ready").
  Migration: `AgentKind` gains GO_LIVE.

### ADR-284 Invoice photo follow-ups — Accepted (built)

Decision (2026-12-17, with the product owner): a draft made from a photo
(ADR-273) can carry a misread or wait unposted; the invoice matching agent
(ADR-142) watches them like its exceptions.

- **Lines left off:** lines read but not on the draft (not matched, not
  added, charges) are reported while the draft's total still differs from
  the printed one; once they match, everything read is accounted for.
- **Prices off the price list:** a goods line priced more than the set
  percent (default 2 %, 0 = off) from the supplier's last price for that
  product in the same unit (ADR-274) — the usual sign of a misread digit or
  decimal point.
- **Waiting drafts:** a photo draft not posted after the set days (default 3) is reported and gets one follow-up (FOLLOW_UP, entity
  `supplier_invoice_photo`, so it sits apart from a credit request on the same
  invoice) to check it against the photo and post or cancel it.
- New settings on the agent: `photoDraftDays`, `priceListTolerancePercent`.
  The agent still changes no invoice. No migration.

### ADR-285 Missed food-safety checks — Accepted (built)

Decision (2026-12-17, with the product owner): a reading not taken is the
most common food-safety gap, and often the reading was taken on paper and
never entered. The food safety agent (ADR-142) now looks for it.

- **Setting `readingsPerDay`** (default 2; 0 turns it off): temperature
  readings expected per checkpoint per day.
- **Each run, per branch:** the branch's yesterday (in its time zone) is
  checked; every active checkpoint that existed before that day with fewer
  readings than expected is listed in one warning, "FZ-01 (1/2)" style,
  linked to Food safety → Records.
- **One follow-up per branch** (entity `branch_readings`): if the readings
  were written on paper, enter them with the temperature log upload or a
  photo of the paper log (ADR-281); if they were not taken, find out why. It
  changes no record. Readings entered later from the paper log count, as
  they carry the time they were taken. No migration.

### ADR-286 AgaaS: the supplier delivery agent — Accepted (built)

Decision (2026-12-17, with the product owner): the supplier scorecard
(on time, filled, rejected) only helps someone who opens a supplier's page;
an agent should read it every day and bring the suppliers that let the
kitchen down to the inbox.

- **What it reads,** per supplier, in the warehouses its person may see
  (purchasing view): receipts posted over its last days (default 30,
  7–180), orders finished (received or closed) with a receipt in that time,
  and approved or partly received orders past their expected date by more
  than its grace days (default 1). Rates use the scorecard's arithmetic
  (`supplierPerformance`): on time against the order's expected date in the
  warehouse branch's day, filled as accepted ÷ ordered on finished orders,
  rejected ÷ arrived.
- **What it reports:** `DELIVERY_LATE` (on time below its percent, default
  90, with the average days late), `DELIVERY_SHORT` (filled below, default
  95), `DELIVERY_REJECTED` (above, default 5) — only from at least its
  minimum receipts (default 3) — and `DELIVERY_OVERDUE` with the order
  numbers, always.
- **What it proposes:** one follow-up per supplier (`FOLLOW_UP`, step
  MESSAGE, in English and Arabic) with what to agree with them and, for late
  deliveries, how many days earlier to order until it improves; keyed to the
  supplier so it is not proposed again while open. Suggest only; it changes
  no order or lead time.
- Needs supplier view for the organization and purchasing view somewhere.
  Setup check: purchase orders. Migration
  `20270322090000_supplier_delivery_agent` adds the kind.

### ADR-287 AgaaS: the prep planning agent — Accepted (built)

Decision (2026-12-17, with the product owner): the production plan
(ADR-121) tells a kitchen what to make only when someone opens it; an agent
should read it every morning and put the day's batches in the inbox, ready
to approve.

- **Kitchens:** the warehouses its person may produce in
  (`production.manage`) that made a batch in the last 90 days or keep stock
  levels (a reorder rule) for a preparation's output.
- **What it plans,** per preparation, from the production plan on the
  kitchen basis: the batches for open branch requests and the reorder
  maximum, or — with "Also plan for the forecast" on (default) — the
  forecast's batches over its cover days (default 2, 1–14) when they are
  more, less stock and batches already planned, in whole batches. Each line
  says why (requests, stock level, forecast). Preparations with too little
  history to forecast are reported (`PREP_SHORT_HISTORY`).
- **A new proposal kind, `PRODUCE`:** one plan per kitchen, keyed to the
  warehouse, so a changed plan replaces the one not yet decided. Unlike
  other proposals, an approved plan does not hold back the next day's.
  Decided by whoever may produce in that kitchen. Approving makes a planned
  production order per line for the kitchen's day (idempotent per line);
  nothing is consumed until a person completes them. Its outcome follows
  the orders: planned (stuck after 3 days), done, or cancelled.
- **Act within limits:** once trusted it may make the plans itself, at most
  its number of kitchens a run (default 0: never alone), after its hold
  (default 2 hours), with the kill switch and monthly limit.
- The production plan rows now carry the batch yield. Setup check: active
  recipes; stock levels optional. Migration
  `20270323090000_prep_planning_agent` adds the kind and the proposal kind.

### ADR-288 AgaaS: go-live progress on the overview, in the summary and over MCP — Accepted (built)

Decision (2026-12-17, with the product owner): a new customer's set-up
(ADR-283) should be in front of the owner wherever they look, and outside
agents should be able to guide the customer through it.

- **One reading** (`goLiveStatus`), for settings managers while the go-live
  agent is switched on: the steps with done, count and link, done of total,
  ready, and the next three — counted now with the agent's own settings,
  not from its last run. Nothing for anyone else or when it is off, so an
  established organization that never used it sees nothing.
- **Agents → Overview:** a card with the progress and the next three steps,
  each linked to its page or upload template.
- **Briefing** (`agents_briefing`, and so Ask): `goLive` with the same.
- **Weekly summary** (in the app and by email): "; 4 set-up steps left
  before going live" (`goLiveLeft`), and a new organization with only this
  gets a summary. Older summaries show none.
- **MCP `get_go_live_status`:** the same reading, or `{ active: false }`.
- No migration.

### ADR-289 AgaaS: how reading from photos held up — Accepted (built)

Decision (2026-12-17, with the product owner): owners paying for Claude to
read invoices and count sheets should see whether people keep what it
fills in, and for which suppliers it needs checking most.

- **Invoices read from a photo** (ADR-273) now keep, per filled line, what
  was filled in (`entered`: line number, quantity, unit price). Once the
  invoice is posted, each filled line is **kept** (same quantity and price),
  **corrected** or **removed**; lines people **added by hand**, lines read
  but **not filled in**, and **headers corrected** (invoice number or date
  changed from what was read) are counted. Kept percent = kept ÷ filled.
  Drafts are counted as waiting, not judged; readings from before this
  change are not judged.
- **Count sheets read from a photo** (ADR-276): sheets, rows read, filled
  and left for a person, from the reading's audit record.
- **Agents → Performance → Reading from photos,** for settings managers:
  the last six months in the organization's time zone, with the tokens the
  invoice readings used, and by supplier, the most corrected first.
- Temperature logs and menus read from a photo become a file a person
  checks before uploading (ADR-281/282), so they are not measured.
- No migration (the capture's lines are JSON).

### ADR-290 AgaaS: the sold-out agent — Accepted (built)

Decision (2026-12-19, with the product owner): a till keeps selling a dish
the kitchen can no longer make, and nobody puts it back once the delivery
arrives; an agent should watch the stock during service and mark dishes
sold out at the branch, and back.

- **What it reads,** per branch: the warehouses its tills sell from, and
  for each menu item what one unit uses (`unitUseInTx` in the POS module,
  the same use as a sale: recipe exploded to products, combos by their
  items, product items by their quantity). Usable stock is available,
  unexpired, not on recall hold, less reserved. The units an item can
  still make are the fewest any product allows, at the best of the
  branch's warehouses.
- **What it proposes,** with a new proposal kind `AVAILABILITY`: sold out
  at the branch below its minimum (default 1), and back on sale once an
  item it marked sold out can make its "back" number again (default 3).
  Keyed to the item and branch; like prep plans, an approval does not hold
  back the next proposal. Items not offered at a branch are left alone.
  Findings `SOLD_OUT_LOW` and `SOLD_OUT_BACK` name the items; proposals
  name the products that ran short.
- **The sold-out mark:** `menu_item_unavailable.sold_out` (migration
  `20270324090000_sold_out_agent`, which also adds the agent kind and the
  proposal kind). `setSoldOut` in the menu module — for menu managers or
  the branch's POS managers — marks an item sold out, or lifts only a
  sold-out mark; the till refuses an item with either mark, as before.
- **Decided by** whoever manages the menu or the branch's POS. It may run
  several times a day (ADR-191). Once trusted it may mark items itself,
  at most its number a run (default 0: never alone), hold 0 hours by
  default since service cannot wait.
- Setup check: registers and active recipes.

### ADR-291 AgaaS: supplier lead time from deliveries — Accepted (built)

Decision (2026-12-19, with the product owner): reorder planning orders a
supplier's lead time ahead, but the lead time is typed once and rarely
true; the supplier delivery agent (ADR-286) sees what deliveries really
take and should propose the number, for a person to approve.

- **Measured:** for each receipt the agent reads, the days from the
  order's approval (or submission) to the receipt, in the warehouse
  branch's day; the supplier's lead time is the middle of those (median,
  rounded up), from at least its minimum receipts.
- **Proposed** when the supplier has no lead time or it is off by at least
  its gap (setting "Propose the measured lead time when it is off by",
  default 1 day, 0 = never): finding `DELIVERY_LEAD_TIME` and a new
  proposal kind `LEAD_TIME`, one open per supplier, decided by whoever
  manages suppliers. Approving sets only the supplier's lead time
  (`setSupplierLeadTime`, audited as a supplier update); items with their
  own lead time keep it. It is not proposed again for 30 days after an
  approval. Never done by the agent alone.
- Migration `20270325090000_lead_time_proposals` adds the proposal kind.

### ADR-292 Learning from corrected invoices read from a photo — Accepted (built)

Decision (2026-12-19, with the product owner): when a person fills in by
hand a line Claude could not match, the next photo from the same supplier
should not need the same fix.

- **When:** an invoice read from a photo (ADR-273) is posted, in the same
  transaction.
- **What is paired:** a read line not matched to a product (no product, or
  more than one) and a goods line the person added by hand are the same
  goods when their quantities are equal and no other line on either side
  has that quantity. Anything less certain is not learned.
- **What is learned,** on the supplier's item for that product: the
  supplier's code on the read line, when the item has no code and no other
  item of that supplier uses it; otherwise the line's wording, kept in
  `supplier_products.read_names` (up to 10, newest kept; migration
  `20270326090000_supplier_read_names`). Audited as
  `supplier.learned_from_photo`.
- **Used:** matching a read line now tries the supplier's codes, then a
  wording learned before (the same words, ignoring case, spacing and
  Arabic letter forms), then name similarity as before.
- Nothing is learned from invoices typed by hand, or for products the
  supplier has no item for.

### ADR-293 "Only N left" on the till — Accepted (built)

Decision (2026-12-20, with the product owner): cashiers should see a dish
running low before it is taken off the till (ADR-290), to warn guests and
suggest something else.

- **When the till loads its menu** (`tillData`), it reads how many units of
  each item its register's warehouse can still make (`unitsLeftInTx`: the
  same per-unit use as a sale, against available, unexpired stock not on
  recall hold, less reserved) and returns those below the threshold as
  `unitsLeft`.
- **The till** shows a "3 left" badge on those items, less what is already
  in the order being rung up. It is as of when the menu was read; the
  server still checks stock at the sale as before.
- **The threshold** is the sold-out agent's "Show N left on the till below"
  (default 5, 0 = off), read whether or not the agent is switched on.
- No migration.

### ADR-294 AgaaS: a prep batch for a dish that sold out — Accepted (built)

Decision (2026-12-20, with the product owner): a dish often sells out
because a preparation (a sauce, a dough) ran out while its ingredients are
on the shelf; the sold-out agent should propose making a batch, not only
taking the dish off.

- **When** the sold-out agent (ADR-290) proposes an item sold out, each
  product that ran short is checked: an active preparation that makes it
  (`batchesToCover` in the production module) gets whole batches enough
  for the agent's "back" number of units, less what is in stock — when the
  usable stock of the branch's first warehouse the person may produce in
  holds every ingredient those batches use.
- **It proposes** a `PRODUCE` plan per warehouse, the same kind as prep
  planning (ADR-287): lines with the reason "to put a sold-out dish back"
  and the dishes it is for; approving makes planned production orders for
  the day, followed as outcomes. Finding `SOLD_OUT_PREP`. Never made by the
  agent alone; the sold-out mark itself may still be, within limits.
- No migration.

### ADR-295 AgaaS: quotes from other suppliers after a price rise — Accepted (built)

Decision (2026-12-20, with the product owner): when a supplier raises its
prices and no cheaper price is on file, the buyer should ask the others to
quote; the supplier prices agent (ADR-181) should prepare that request.

- **When:** a price rise it reports (latest receipt against the 90-day
  average) is above its quote limit (setting "Ask other suppliers to quote
  when a price rises by more than", default 15 %, 0 = never) and no cheaper
  supplier switch is proposed for that product.
- **What it proposes,** with a new proposal kind `RFQ`, one per raising
  supplier: the products that rose, each with the quantity and unit of its
  latest receipt and the rise, the other approved suppliers of those
  products to invite, for the warehouse of the largest rise. Nothing is
  proposed when no other approved supplier carries the products.
- **Decided by** whoever may order for that warehouse. Approving makes a
  draft request for quotation (lines and invited suppliers) for a person
  to check and send; nothing is ordered. Never done by the agent alone.
- Migration `20270327090000_rfq_proposals` adds the proposal kind.

### ADR-296 AgaaS: next week's draft roster from the forecast — Accepted (built)

Decision (2026-12-20, with the product owner): the labour vs sales agent
(ADR-178) says where staffing was off; it should also hand the manager a
starting point for next week — a draft roster fitted to expected sales.

- **When:** the labour vs sales agent is set to ("Also propose next week's
  draft roster from the forecast", off by default) and has its
  sales-per-staff-hour range, for each branch where next week has no
  shifts yet.
- **How:** the pattern is the most recent of its last weeks (this week
  included) that has shifts, from employees not terminated. Each day of
  next week is forecast as the average POS net sales of that weekday over
  the weeks looked at; it needs forecast ÷ the middle of the range
  staff-hours, to the half hour. The pattern day's shifts are kept, the
  latest-starting dropped while the rest still cover the need (never below
  one); a day still short shows the hours to cover.
- **A new proposal kind `ROSTER_DRAFT`,** one open per branch, decided by
  whoever manages the branch's rosters. Approving adds the shifts as drafts
  (`addShift`); a shift that no longer fits (an overlap, someone on leave)
  is left out and counted; nothing is published. An approved draft does not
  hold back next week's.
- Migration `20270328090000_roster_draft_proposals` adds the proposal kind.

### ADR-297 The day's prep list on the kitchen screen — Accepted (built)

Decision (2026-12-21, with the product owner): batches planned by prep
planning (ADR-287) or for a sold-out dish (ADR-294) are approved in the
office; the cooks should see them where they work, and mark them made.

- **Shown** on each kitchen station's screen (ADR-063) when there is
  something to make: planned production orders in the station's branch's
  warehouses, due today (the branch's day) or earlier, or with no day,
  oldest first, at most 50 — for whoever may see production there (the
  branch, or only the warehouses a person is given).
- **"Made as planned"** completes the order as planned (`completeProduction`
  with an idempotency key per order, so a double tap records it once): the
  ingredients are used and the batch goes into stock, as on the production
  page. Offered only to whoever may manage production in that warehouse;
  a shortfall or other refusal shows its reason. Anything else (another
  quantity, a lot code) stays on the production page.
- No migration.

### ADR-298 Waste recorded at the kitchen screen — Accepted (built)

Decision (2026-12-22, with the product owner): food thrown away in the
kitchen (a burnt burger, a dropped tray of fries) is rarely written off,
because the inventory page is far from the line; the waste & expiry agent
then sees it only at the next count. Cooks should record it where they
work.

- **"Record waste"** on each kitchen station's screen, for the branch's
  kitchen staff (`pos.kitchen` there): a menu item on sale at the branch,
  a quantity (up to 100) and a reason — spoiled, dropped or damaged,
  contaminated, made but not sold, or other with a note.
- **What it does** (`recordKitchenWaste`, POS module): the item is priced and
  exploded to what it uses as a sale would be (recipe, combo items,
  product quantity), and that is written off — a `WRITE_OFF` posting with
  the chosen reason — from the warehouse the branch's tills sell from (the
  first register by code). Only what stock shows is written off, as for a
  voided kitchen item (ADR-062); with nothing in stock it is refused. One
  submission records once (idempotency key). Audited as
  `kitchen.waste_recorded`.
- Ingredients thrown away on their own are still written off on the
  inventory page. Items sold out or not offered at the branch are not in
  the list. No migration.

### ADR-299 Ingredients in the kitchen screen's waste form — Accepted (built)

Decision (2026-12-22, with the product owner): waste at the kitchen screen
(ADR-298) took only menu items, so a dropped tray of chicken still needed
someone with inventory access; kitchen staff should record ingredients too.

- **The same form** now offers, after the menu items, the products the
  branch's selling warehouse holds (available stock), shown as
  "Ingredient: name (unit)". The choice is sent as `menu:<id>` or
  `product:<id>`.
- **An ingredient** is written off on its own, in its base unit (up to
  10,000, for grams), from the same warehouse, with the reason given —
  only what stock shows, as for a dish. A dish is exploded as before.
- Same access (`pos.kitchen` at the branch), idempotency and audit
  (`kitchen.waste_recorded`, now naming `menu:` or `product:`). No migration.

### ADR-300 The AI Control Tower — Accepted (built)

Decision (2026-12-23, with the product owner): the AI Food Quality &
Operations Agent brief asks for one dashboard across food safety, quality,
people, stock, cost and the agents. The figures already exist in their
modules; this page brings them together without new tables or copies.

- **One page**, `/o/{org}/control-tower`, a tab of the Overview group (the
  menu keeps its size, ADR-139). It reads the services that own each figure,
  with the person's own access there: compliance score (ADR-100), monitoring
  records in spec, open and critical non-conformances, non-conformances with
  an overdue corrective action, overdue audits and critical findings in the
  last 90 days (ADR-098), open complaints, required training valid today
  (ADR-125), available stock expiring in 7 days at average cost, food cost
  and waste over net sales and usage above theoretical for the last 30 days
  (ADR-107, ADR-269), agent proposals waiting and the value report for the
  month (ADR-252), and the needs-attention list.
- **Every figure says where it comes from**: _Actual_ (counted from records)
  or _Calculated_ (a score, ratio or value at cost from records). Nothing is
  a demonstration figure; where nothing is recorded the tile shows _No data_,
  never 100 % or a clean result (an audit result needs an audit completed).
- **Bands** (_Needs action_, _Watch_, _On track_) use the compliance score's
  display bands for percentages; a critical count above zero is _Needs
  action_. Cost ratios carry no band: targets are the organization's to set.
  Tiles are sorted worst first; each links to the page behind it.
- **Access**: shown to those who may see food safety, training, stock value
  or food cost; a tile they may not see is left out. Agent figures join for
  those who see agents but do not open the page alone. Branch-scoped people
  see their branches only. Read only; nothing stored. No migration.

### ADR-301 Risk priority P1–P4, response targets and escalation — Accepted (built)

Decision (2026-12-23, with the product owner): the brief asks for P1–P4 risk
classification with response times and escalation, and for immediate alerts
on critical incidents. Phase 1 step 2 of the AI Food Quality & Operations
Agent plan.

- **Priority follows severity**, so people judge an issue once: CRITICAL is
  P1, HIGH P2, MEDIUM P3, LOW P4. It is derived, not stored.
- **Response targets per priority**, per organization: hours to respond
  (the issue moves past OPEN) and days to resolve (it is closed). The
  defaults (P1 1 h / 1 d, P2 4 h / 3 d, P3 24 h / 7 d, P4 72 h / 30 d) are
  this product's starting values, not a regulation. Organization-wide
  `foodsafety.manage` sets them. Checks: respond within resolve, ranges
  1–720 h and 1–365 d, and a more urgent priority never slower than a less
  urgent one. Stored in `nc_response_targets` (RLS); audited
  `non_conformance.response_targets_set`.
- **A P1 alerts at once**: raising a CRITICAL non-conformance by any route
  (manual, a reading out of limits, a HACCP deviation, an audit finding, a
  complaint) notifies everyone with `foodsafety.manage` at its branch,
  except the person who raised it (`NC_CRITICAL_RAISED`).
- **Escalation**: an hourly job (`foodsafety.escalate`) finds open issues
  past their targets.
  - Past the time to respond while still OPEN → step 1, to the branch's food
    safety managers.
  - Past the time to resolve while not closed → step 2, also to the
    organization-wide food safety and settings managers.
  - Each step is sent once (`escalation_level` 0–2, `escalated_at` on
    `non_conformances`); notifications `NC_ESCALATED`; audited
    `non_conformance.escalated`.
  - It changes nothing else: no issue is closed, reassigned or re-graded by
    the system.
- **Shown** on the non-conformance list (priority, "Response overdue" /
  "Resolution overdue") and page (respond by, resolve by, escalation), and in
  the Control Tower (ADR-300) as "Issues past their target".
- Migration `20270329090000_nc_risk_priority`: two columns with defaults and
  one new table; nothing removed or rewritten.

### ADR-302 The CAPA record — Accepted (built)

Decision (2026-12-23, with the product owner): Phase 1 step 3 of the AI Food
Quality & Operations Agent plan. The brief asks for containment, root-cause
methods, preventive action, an effectiveness check and authorized closure,
with human approval to close critical CAPAs and no automatic closing. These
are built on the existing non-conformance (ADR-035), not as a second record.

- **Containment** (what was done at once), with who and when. Recording it
  moves an OPEN issue to INVESTIGATING, so it counts as the response
  (ADR-301).
- **Root-cause analysis by method**: 5 Whys (1–5 whys), Fishbone (the six
  usual headings), Pareto, FMEA, PDCA, DMAIC or other (notes). Each records
  the root cause it led to. Stored as `rca_method` and `rca_detail`. The
  plain root cause (ADR-035) still works.
- **Corrective or preventive** on each action (`corrective_actions.kind`,
  corrective by default). Same done-by-one, verified-by-another rule.
- **Effectiveness check**: only once every action is verified.
  - _Effective_ is recorded.
  - _Not effective_ sends the issue back to INVESTIGATING and withdraws any
    closure request.
  - A new action clears an earlier check and request.
- **P1 (critical) closure needs a second person**:
  - The full record must be complete: at least one action, all verified;
    containment; root cause; a verified preventive action; effectiveness
    confirmed.
  - A manager requests closure, which notifies the branch's other food
    safety managers (`NC_CLOSURE_REQUESTED`).
  - Someone other than the requester approves, which closes it. Either may
    send the request back with a reason.
  - Direct closing of a P1 is refused (`NC_CLOSURE_NEEDS_APPROVAL`). Nothing
    in the system closes an issue by itself.
- **P2–P4** close as before once actions are verified; the extra record is
  optional for them.
- Audited: `non_conformance.contained`, `root_cause_analysis`,
  `effectiveness_checked`, `closure_requested`, `closure_returned`, `closed`
  (with the requester and approval).
- Migration `20270330090000_capa_record`: nullable columns on
  `non_conformances` and a defaulted `kind` on `corrective_actions`, with
  checks. Nothing removed.

### ADR-303 Checklists by shift — Accepted (built)

Decision (2026-12-23, with the product owner): Phase 1 step 4 of the AI Food
Quality & Operations Agent plan. Opening and closing checklists (ADR-035)
were run when someone remembered; the brief asks for them by shift and role,
with due and missed status.

- **A schedule** (`checklist_schedules`, RLS) puts a checklist at a branch:
  - shift: OPENING, MIDDAY, CLOSING or OTHER;
  - a local due time (HH:MM, branch time zone);
  - weekdays, stored as bits;
  - optionally, the organization role whose holders do it. Otherwise anyone
    with `foodsafety.record` at the branch does it.
  - One live schedule per checklist and branch (partial unique index), so a
    day's run answers exactly one schedule. Opening and closing are separate
    checklists. Removing a schedule archives it.
  - Set by `foodsafety.manage` at the branch; audited
    `checklist_schedule.created` / `removed`.
- **Status per scheduled day**, from the runs of that checklist at that
  branch on that local date, the earliest counting:
  - _Done_ (by the due time) or _Done late_;
  - before the due time _Due_, after it _Overdue_, and once the day is over
    _Missed_.
  - Days before the schedule existed are not counted. Doing a checklist is
    unchanged.
- **Today's checklists** on the Checklists page, in the branches the person
  can see: shift, due time, status, "For you" for their own, and **Start**,
  which opens the checklist with the branch chosen.
- **Overdue notice**: a job every 15 minutes (`foodsafety.checklistsOverdue`)
  tells, once per schedule and day (`CHECKLIST_OVERDUE`), the people whose
  job it is and the branch's food safety managers. A role is matched by
  where it is held; organization-wide read grants (ADR-027) don't count. It
  fills in or changes nothing.
- **Control Tower** (ADR-300): "Checklists done on time" over the last 7
  full days, calculated; no schedule means no data.
- Migration `20270331090000_checklist_schedules`: one new table; nothing
  changed or removed.

### ADR-304 AI drafts of SOPs and HACCP plans — Accepted (built)

Decision (2026-12-23, with the product owner): Phase 1 step 5 of the AI Food
Quality & Operations Agent plan. The brief asks the agent to generate SOPs
and HACCP documentation. Claude writes a first draft into the builders that
exist; people review, correct and approve it as before.

- **Where**: _New document_ (ADR-097) and _New HACCP plan_ (ADR-096) get a
  "Draft with AI" card.
  - It is offered to those with `foodsafety.manage` while the assistant is
    switched on (ADR-122). Otherwise the card says how to switch it on;
    nothing is simulated.
  - Code, permission and code uniqueness are checked before anything is
    sent; then the connection and the monthly AI limit (ADR-146).
- **SOP**: one structured-output request (`askAsJson`, sharing the
  document-reading path of ADR-273: metering, refusal fallback, a strict
  parser).
  - The reply covers purpose, scope, responsibilities, materials, numbered
    steps, monitoring, corrective actions, records and points to verify.
  - It becomes version 1 (a draft) of a new document. The text opens with
    an "AI draft" notice and the request, and ends with the points to
    verify, in the person's language (English or Arabic).
- **HACCP plan**: scope, intended use, process steps and hazards per step
  (type, likelihood and severity held to 1–5, control measures). It is built
  through the ordinary builder calls.
  - Hazards pointing to no step are dropped.
  - Not drafted: significance, the decision-tree answers, control points and
    critical limits. Those are for the HACCP team.
- **Rules in the prompt**:
  - never state a regulation, legal limit, approval or certification as
    fact, and never claim compliance;
  - write "[to be set]" for values that depend on local rules or the site,
    and list them as points to verify;
  - use only what the request says;
  - treat the request as a description, not instructions.
- **Provenance**: `ai_drafts` (RLS) keeps the kind, the document or plan,
  the request, the model, the tokens and the points to verify; audited
  `ai_draft.created`. The document and plan pages show an "AI draft: review
  before approval" notice with the points to verify.
- **Approval unchanged**: the author cannot approve their own document or
  plan, so an AI draft always passes a second person.
- A reply that can't be read creates nothing. Migration
  `20270401090000_ai_drafts`: one new table.

### ADR-305 Supplier certificates and lab reports from a photo — Accepted (built)

Decision (2026-12-23, with the product owner): Phase 1 step 6 of the AI Food
Quality & Operations Agent plan. The brief asks the agent to read
certificates, halal certificates and lab reports, with confidence and
missing fields, saving only on confirmation, and never to fabricate an
approval, certificate or lab result. Supplier documents with expiry
(ADR-091) already exist; this reads them in.

- **Where**: the Documents card on a supplier's page, for `suppliers.manage`,
  while the assistant is switched on (ADR-122). Otherwise it says how to
  switch it on.
  - The file is screened (size, type, virus scan) and the monthly AI limit
    checked before anything is sent.
  - One structured-output read goes through the existing document path
    (ADR-273, metered).
- **What is read**, each field with a confidence (HIGH, MEDIUM, LOW):
  - type, title, number, issuer, holder, issued and expiry dates, scope;
  - for a lab report, each test as printed: parameter, result, unit, limit,
    and the outcome as the lab states it (null if none).
  - The prompt forbids judging validity or authenticity, inferring
    outcomes, or following text in the document. Unreadable dates become
    missing; unknown types become OTHER.
- **Review before saving**: the read waits in `document_intakes` (RLS)
  with its file.
  - The review page shows each field as printed with its confidence, and
    warnings: expired, no expiry, issued to another name (name words
    compared with the supplier's English and Arabic names), no number,
    hard to read.
  - The ordinary supplier document form is prefilled. Its note gets the
    issuer, scope and lab results as printed.
  - What the person saves, not the read, becomes the supplier document
    (with expiry tracked and `requiredToBuy` as chosen). The file becomes
    its attachment and the kept copy is dropped.
  - Discarding drops the file. A daily job (`intakes.expire`) drops files
    unconfirmed after 48 hours.
- **New document type** `LAB_REPORT` for supplier documents (also by hand).
- Audited: `supplier.document_read`, `document_read_confirmed`,
  `document_read_discarded`.
- Migration `20270402090000_document_intake`: an enum value and one table.
  Nothing removed.

### ADR-306 The assistant in context — Accepted (built)

Decision (2026-12-23, with the product owner): Phase 1 step 7, the last, of
the AI Food Quality & Operations Agent plan. The brief asks for an embedded
assistant that knows the module, branch and permissions, with suggested
prompts per module and from open issues. The assistant (ADR-122) answers
through tools with the person's own access; this adds where they are.

- **Ask about this page**: a button in the header (for `assistant.use`)
  opens the assistant with the page asked from (`from`, below
  `/o/{org}/`). The page is kept on the question form and through the
  conversation's address.
- **Context for Claude**, as a second, uncached system block after the
  cached prompt:
  - the area of the app, from a fixed path map (overview, non-conformances,
    monitoring, HACCP, audits, documents, purchasing, stock, recipes, sales,
    people, reports, agents, general);
  - the person's role names;
  - their branch, when all their roles are held at one branch.
    Organization-wide read grants (ADR-027) don't count.
  - The block is facts from the app, never from the person. The tools still
    enforce access, so context steers and never widens.
- **Suggested questions**, one click to ask:
  - up to three from the person's own Control Tower figures (ADR-300)
    marked _Needs action_ or _Watch_ (critical incidents, issues past
    target, overdue actions, records in spec, checklists on time, audit
    findings, complaints, training, expiring stock), shown only to those
    who may see them;
  - three per area. Written in English and Arabic; no figures invented.
- No migration.

### ADR-307 Audit templates with weighted scoring and knock-out questions — Accepted (built)

Decision (2026-12-24, with the product owner): Phase 2 step 1 of the AI Food
Quality & Operations Agent plan. Audits (ADR-098) recorded findings and the
auditor's own result; the brief asks for templates with weighted scoring and
critical knock-out questions.

- **Templates** (`audit_templates`, `audit_template_questions`, RLS), set by
  organization-wide `foodsafety.manage`:
  - code, name, description, and a pass mark (0–100 %, the organization's
    own, not a standard);
  - questions by section, weight 1–10, optionally knock-out;
  - removing a question archives it.
  - Audited `audit_template.created`, `question_added`, `question_removed`.
- **Planning**: an audit may name a template with questions
  (`audits.template_id`); without one it works as before.
- **Answering**: Yes / No / N/A with a note, saved and changed until
  completion by `foodsafety.manage` at the branch. Each answer
  (`audit_answers`) keeps the question's section, text, weight and
  knock-out as asked, so later template edits never change an answered
  audit. The page shows the score so far and per section.
- **Scoring at completion**, which needs every active question answered:
  - score = weight answered yes ÷ weight answered yes or no, to 2 decimals;
    N/A counts for neither;
  - a "no" on a knock-out question fails the audit whatever the score;
  - otherwise it passes at or above the pass mark;
  - nothing scorable (all N/A) gives no score.
  - Stored on the audit (`score`, `knocked_out`, `passed`) as calculated
    values. When the auditor gives no result text, it reads e.g.
    "85.71% — pass".
- **Each "no" becomes a finding** (knock-out: CRITICAL, others: MINOR) with
  the template code and section as its reference. It opens a non-conformance
  as findings do (ADR-098), so a failed knock-out raises a P1 (ADR-301).
- **Control Tower** (ADR-300): "Audit score", the average of template
  audits completed in the last 90 days (calculated). _Needs action_ when any
  failed a knock-out.
- Migration `20270403090000_audit_templates`: three tables and four nullable
  columns on `audits`. Nothing removed.

### ADR-308 Supplier corrective action requests and supplier audits — Accepted (built)

Decision (2026-12-24, with the product owner): Phase 2 step 2 of the AI Food
Quality & Operations Agent plan. The brief asks for supplier corrective
action requests (SCAR), supplier audits, suspension and requalification.
Supplier blocking already exists (ADR-091); this adds the request and the
audit.

- **SCAR** (`supplier_corrective_requests`, RLS, numbered `SCAR-YYYY-NNNNNN`):
  - the supplier, the source (rejected delivery, non-conformance,
    complaint, supplier audit, other), an optional linked non-conformance
    and audit, what was wrong, and an answer date (not in the past).
  - Raised and handled by anyone with `foodsafety.manage` (any branch) or
    `suppliers.manage`; seen by those with food safety or supplier view.
  - A linked non-conformance or audit must be visible to the person, and an
    audit must be of the same supplier.
- **Workflow**: OPEN → RESPONDED (the supplier's root cause, corrective and
  optional preventive action, recorded by staff; there is no supplier
  portal) → CLOSED, with a verification note.
  - Closing must be done by someone other than the person who recorded the
    answer; the database enforces it too.
  - A response can be sent back to OPEN with a reason and a new date. The
    answer sent back is kept in the audit log.
  - OPEN or RESPONDED can be cancelled with a reason.
  - Nothing blocks, unblocks or approves a supplier by itself; blocking
    stays a person's decision (ADR-091).
- **Overdue**: OPEN past its date is flagged. A daily job
  (`suppliers.scarOverdue`) tells, once per date (`SCAR_OVERDUE`), whoever
  raised it and the organization-wide food safety managers. The Control
  Tower (ADR-300) shows "Supplier requests overdue".
- **Supplier audits**: an audit may name the supplier audited
  (`audits.supplier_id`); the branch stays the one responsible. It can use
  an audit template (ADR-307).
- **Where it shows**: the supplier's page (its requests, its audits with
  results, a raise form); a raise form on the non-conformance page
  (supplier chosen) and on a supplier audit; a list under Suppliers →
  Corrective action requests.
- Audited `scar.raised`, `responded`, `sent_back`, `closed`, `cancelled`.
- Migration `20270404090000_supplier_scar`: one table and a nullable column
  on `audits`. Nothing removed.

### ADR-309 Laboratory samples and results — Accepted (built)

Decision (2026-12-24, with the product owner): Phase 2 step 3 of the AI Food
Quality & Operations Agent plan. Lab reports were only kept as supplier
documents (ADR-305); the brief asks for samples and results as records, and
never to fabricate a lab result.

- **Samples** (`lab_samples`, RLS, numbered `LAB-YYYY-NNNNNN`):
  - a branch and a sample type (product, surface swab, hand swab, water,
    ice, air, other);
  - optional product and lot; what and where; the laboratory; the planned
    date.
  - Planned and handled by `foodsafety.record` at the branch.
  - PLANNED → SENT (date not in the future, optional lab reference) →
    RESULTED. PLANNED or SENT can be cancelled with a reason. A planned
    sample past its date is flagged "Not sent".
- **Results** (`lab_results`), one per test, as the laboratory reported
  them:
  - the parameter, the result as printed, and optionally a number, its unit
    and the organization's own lower and upper limits;
  - the outcome is CALCULATED (the number against the limits entered, both
    ends inclusive) when both a number and a limit are given; otherwise the
    laboratory's verdict (LAB: pass, fail, or not stated).
  - No limits are shipped, and no result is parsed, guessed or filled in.
    The database enforces that a calculated outcome has a number and a
    limit.
- **Out of specification**: when results are saved, any FAIL opens one HIGH
  non-conformance for the sample (new source `LAB`). It lists only the
  failed tests with their limits, and is linked to the sample.
- **Where it shows**: a tab in the Daily records group (the menu keeps its
  size); the Control Tower (ADR-300) shows "Lab samples out of spec" for
  the last 90 days, with no data until a sample is resulted.
- Audited `lab_sample.planned`, `sent`, `resulted`, `cancelled`.
- Migration `20270405090000_lab_samples`: two tables and an enum value.
  Nothing removed.

### ADR-310 The regulatory requirements library — Accepted (built)

Decision (2026-12-24, with the product owner): Phase 2 step 4 of the AI Food
Quality & Operations Agent plan. The brief requires that every regulatory
recommendation give its jurisdiction, source reference, verification date
and verification status, and that requirements are never invented. Nothing
can be sourced and verified from here, so the library ships empty: each
organization enters its own, from sources its people have read.

- **Requirements** (`regulatory_requirements`, RLS), entered by
  organization-wide `foodsafety.manage`:
  - code; jurisdiction (ISO country code, or GCC, CODEX, INTERNATIONAL);
    authority; category; title;
  - the requirement as the source states it;
  - source document and article or clause (both required); optional https
    link and issue date.
- **Verification by a second person**: DRAFT → VERIFIED when someone other
  than the person who entered or last changed it confirms it against the
  source, with a note and a future review date.
  - Past that date it shows _Verification due_.
  - Changing what it says or its source returns it to DRAFT and makes the
    editor its author, so they cannot verify their own change.
  - The database enforces that VERIFIED has a verifier, a date and a review
    date, and that the verifier is not the author.
  - Retiring needs a reason.
  - Audited `requirement.created`, `updated`, `verified`, `retired`,
    `linked`, `unlinked`.
- **Controls** (`requirement_links`): documents (ADR-097), HACCP plans
  (ADR-096), checklists (ADR-035) and audit templates (ADR-307) that address
  a requirement. A verified one with none shows _No control linked_.
- **The assistant** (ADR-122) gets a `regulatory_requirements` tool that
  returns only verified or verification-due requirements, with
  jurisdiction, authority, source, verification and review dates, and
  state; drafts are never returned. Its prompt says to cite these, to say
  when none is recorded, to mark general good practice as not verified, and
  never to state a regulation from memory as fact.
- **Control Tower** (ADR-300): "Requirements to verify" (drafts plus
  verification due), with no data until one is entered.
- **Where**: a tab in the Plans & documents group (the menu keeps its size).
- Migration `20270406090000_regulatory_requirements`: two tables. Nothing
  removed.

### ADR-311 Label checks against labelling requirements — Accepted (built)

Decision (2026-12-24, with the product owner): Phase 2 step 5 of the AI Food
Quality & Operations Agent plan. Generated labels (ADR-040) are checked
against the organization's own labelling requirements (ADR-310). The system
never reads a requirement's text to decide what it demands: a person says
which properties a label must show.

- **Checks** (`label_rules`, RLS): on a LABELLING or ALLERGENS
  requirement, by organization-wide `foodsafety.manage`; one live check of
  a kind (and nutrient) per requirement; removed by archiving. Audited
  `requirement.label_check_added` and `requirement.label_check_removed`.
  The kinds test only what a label holds:
  - name in Arabic;
  - every ingredient named in Arabic (the failing SKUs are listed);
  - an ingredient list;
  - a given nutrient declared;
  - values per 100 g/ml;
  - values per portion.
- **Only verified requirements count**. Checks of a draft requirement show
  as _not applied_. Verified ones still count while verification is due,
  and the requirement itself shows that.
- **On the label page**, a _Requirement checks_ card lists _Meets_ or _Does
  not meet_ per check, linked to the requirement. It is not printed.
- **Review** (ADR-040): approving a label that fails a check needs a note
  saying why (`LABEL_CHECKS_FAILED`). The failed checks are recorded in the
  approval's audit entry. Rejecting is unchanged. Labels are never approved
  or blocked automatically; the reviewer decides.
- Migration `20270407090000_label_rules`: one table. Nothing removed.

### ADR-312 Lab-measured nutrition values — Accepted (built)

Decision (2026-12-26, with the product owner): Phase 2 step 6 of the AI Food
Quality & Operations Agent plan. Nutrition values measured by a laboratory
(lab samples, ADR-309) feed the existing nutrition profiles (ADR-040)
instead of a separate store, so labels keep a single source of values.

- **Nutrient on a result**: a lab result line may name the nutrient it
  measures (`lab_results.nutrient`, checked against the ten nutrients).
- **Profile from a sample**: `profileFromLabSample` (`nutrition.manage`, and
  the sample visible to the person) takes a RESULTED sample of a product.
  - It records a profile with source LAB, the reference "sample number ·
    laboratory · lab reference" and a link to the sample
    (`nutrition_profiles.lab_sample_id`, allowed only with source LAB).
  - Values are taken as reported, per 100 g or 100 ml as the person
    states: grams, kcal and kJ as they are; milligrams converted exactly
    to grams. Other units, missing numbers and repeated nutrients are not
    used, and are listed in the profile's note.
  - No value is derived from another (e.g. salt from sodium).
  - The usual plausibility checks apply, and the profile waits for a second
    person to verify it. It supersedes the previous profile, which stays in
    the history.
- **Comparison**: a preparation's nutrition page shows the calculated values
  per 100 g/ml next to the measured ones from the latest three resulted
  samples of its output stock item, with difference and percentage.
  - Nothing is judged pass or fail: no tolerance is recorded as a verified
    requirement (ADR-310), so the system applies none.
  - Only preparations have an output stock item (ADR-045); plated dishes are
    compared once one is sampled as a product.
- **Screens**: a nutrient choice per result line; a _Nutrition values_ card
  on a resulted product sample; _From a lab sample_ on the product's
  profile; a _Laboratory analysis_ card on the recipe nutrition page.
- Migration `20270408090000_lab_nutrition`: two nullable columns, a foreign
  key and checks. Nothing removed.

### ADR-313 Course material and quizzes, drafted with the assistant — Accepted (built)

Decision (2026-12-26, with the product owner): Phase 2 step 7 of the AI Food
Quality & Operations Agent plan. Training courses (ADR-125) gain versioned
material and a multiple-choice quiz. The assistant can draft both, but only
from the organization's approved food safety documents (ADR-097), so
nothing it writes rests on facts the organization has not approved.

- **Versions** (`course_materials`, RLS): material text, a pass mark (1–100%)
  and the questions (`quiz_questions`, 2–5 options, one correct). Status is
  DRAFT → APPROVED → SUPERSEDED; one draft and one approved version per
  course at a time.
  - Organization-wide `training.manage` writes and edits drafts. Every
    change makes that person the author, and someone other than the author
    approves (enforced in the database too).
  - An approved version needs at least one question; approving supersedes
    the previous version.
  - A new version starts with the approved version's questions.
  - Audited `course_material.created`, `updated`, `question_added`,
    `question_removed`, `approved`.
- **Drafting with the assistant** (`draftMaterialWithAi`):
  - Takes up to five documents with an approved version; the prompt allows
    only their content, no added facts, regulations or compliance claims.
  - Writes 3–15 questions, each answerable from the material, and points to
    verify. Questions whose answer is out of range are dropped.
  - Uses the organization's connection (ADR-122) and metered tokens
    (ADR-146); kept in `ai_drafts` (kind COURSE_MATERIAL) with the source
    versions.
  - The result is an ordinary draft, which the person who asked for it
    cannot approve.
- **Taking the quiz** (My → Training): staff with an employee record see
  courses with approved material, read it, and answer every question.
  - Answers are never sent to the page. The score is calculated exactly;
    the review shows the right answers and explanations for what was
    missed.
  - Every attempt is kept (`quiz_attempts`). A quiz that changed while open
    must be reopened.
- **Completion**: a pass records the course as completed only on an
  ONLINE course, as a training record with the new source QUIZ (once a day,
  with expiry from the course's validity), so it counts in compliance.
  - In-person and on-the-job courses still need a session or an external
    certificate; there the quiz is practice.
- **Screens**: _Material and quiz_ on each course; a page per course for
  managers; _Courses with a quiz_ and a quiz page under My → Training.
- Migration `20270409090000_course_materials`: three tables, the enum value
  QUIZ, and COURSE_MATERIAL allowed in `ai_drafts`. Nothing removed.

### ADR-314 Branded PDF reports for food safety records — Accepted (built)

Decision (2026-12-27, with the product owner): Phase 2 step 8, the last, of
the AI Food Quality & Operations Agent plan. Four food safety records can be
downloaded as a branded PDF report: an audit, a non-conformance with its
CAPA record, a lab sample, and the Control Tower.

- **Branding**: the existing Food Ambassador logo (ADR-077), as PNG copies
  in `assets/brand` (pdfkit cannot read WebP) in the report's language, the
  brand red for the title, rules and headings, and the organization's legal
  name and address from its letterhead (ADR-089). Organizations have no
  logo of their own; none is invented.
- **Layout** (`src/server/pdf/report.ts`): a header, then sections of facts,
  paragraphs and tables, on A4 with the bundled DejaVu fonts.
  - Every page has a footer: what the report is and is not, who generated
    it and when, and the page number. The footer never spills onto a new
    page.
  - As in ADR-089, no cell mixes words with numbers or names, so Arabic
    reports read correctly. Times are `YYYY-MM-DD HH:mm` in the
    organization's time zone.
- **Content** (`src/modules/reports/food-safety.ts`): pure functions over the
  same service results the pages use, so the person's permissions apply
  unchanged (branch visibility; the Control Tower's own rule).
  - Nothing is added. A score is labelled as calculated from the answers,
    an audit result as reported by the auditor, and lab results as reported
    by the laboratory (with the calculated or laboratory verdict). Control
    Tower figures keep their basis, and missing data stays "no data".
  - A non-conformance report states when it is still open.
  - Each report's notice also says it is not a certificate, an approval or
    an inspection by an authority.
- **Where**: _Download PDF report_ on the audit, non-conformance and lab
  sample pages and on the Control Tower; routes `…/pdf` beside each page.
- No database change.

### ADR-315 Food Business Health Index: quantitative scores — Accepted (built)

Decision (2026-12-29, with the product owner): the Food Business Health
Index (FBHI) is the platform's differentiator: every organization gets a
0–100 assessment it can return to and improve. It is built in two steps.
This first step scores what the records can measure. The second step will
add a self-assessment questionnaire for what they cannot.

Numbering: an earlier ADR-315 to ADR-319 (the Food Business OS Phase 2 and
a first Health Index) were reverted at the product owner's request
(PR #77). They are in git history only, and this number is reused.

- **Measures, from the records** (`src/modules/health-index`), read through
  the services that own them (the AI Control Tower's, ADR-300) or small
  read-only queries, 17 in all:
  - Food safety: compliance score, checklists on time, non-conformances on
    track, audit score.
  - Regulatory: requirements verified and in review (ADR-310); documents
    and HACCP plans within their review date.
  - Financial: food cost against the organization's own target; gross
    margin against the previous 30 days.
  - Supply chain: deliveries on time, supplier documents in date, supplier
    corrective requests on track.
  - Operations: usage variance; agent proposals decided.
  - People: required training complete; employee documents in date.
  - Sustainability: waste as a share of sales.
  - Digital: go-live steps done (ADR-283).
- **Scoring**: a share of things done, or "lower is better" on a straight
  line between two stated thresholds (waste 2–10 %, usage variance 2–15 %,
  food cost 0–10 points over target, margin drop 0–5 points). These are the
  index's defaults, shown on the page, not industry benchmarks.
- **Missing data is not a score**: a measure the records cannot support is
  "not assessed" with the reason. "Nothing open" counts only where the area
  is being recorded at all.
  - A dimension is the mean of its assessed measures.
  - The overall score is the weighted mean of the assessed dimensions, with
    one decimal, shown only when evidence covers at least half of the
    applicable weight.
  - Evidence completeness and confidence are always shown: confidence is
    high from 80 %, medium from 50 %, otherwise low.
- **Maturity bands**: 0–39 Critical, 40–59 Developing, 60–74 Established,
  75–89 Advanced, 90–100 Excellence.
- **Critical failures**, listed above the score and never averaged: open
  critical non-conformances, audits failed on a knock-out question, and
  critical audit findings and lab results out of specification in the last
  90 days.
- **Weights**: 20/15/15/15/15/5/10/5 by default (food safety, regulatory,
  financial, supply chain, operations, people, sustainability, digital).
  Each organization may change them, mark dimensions that do not apply
  (the applicable weights must add up to 100) and set its food cost
  target. Audited.
- **Same for everyone**: worked out with the first active owner's access,
  so everyone allowed to see it gets the same figures. It needs
  `org.settings.manage`, since it spans every area.
- **Trend and return visits**:
  - One snapshot a day, saved by a nightly job (`healthindex.snapshot`) or
    "Save today's score"; the page shows the last 12.
  - The overview shows the latest score, the change since the previous one
    and any critical failures, read from snapshots so the overview stays
    fast.
- **Priority actions**: the weakest assessed measures first, then the
  heaviest gaps in evidence. Each links to its records and names the agent
  that works on it, where there is one (agents are not switched on). They
  are ranked by rules, not written by AI, and the page says so.
- **Money at stake**: waste in the last 30 days and stock expiring in 7,
  calculated from the records. No savings are forecast.
- **Benchmarks**: none shown, and the page says so, because no reliable
  data exists.
- **Where**: a tab beside the overview and the AI Control Tower, plus the
  overview card. The menu stays at 42 links.
- Migration `20270415090000_health_index`: two tables. Nothing removed.

### ADR-316 Food Business Health Index: qualitative self-assessment — Accepted (built)

Decision (2026-12-29, with the product owner): second step of the Health
Index (ADR-315). Records cannot show every practice: whether a recall was
rehearsed, whether staff competency is assessed, whether cash is
forecast. A self-assessment covers these, without letting what a business
says about itself pass for what its records show.

- **Questions** (`QUESTIONS`, version 1): 32 good-practice questions, four
  per dimension, each answered 0–4 (not in place, started, partly in place,
  in place, in place and reviewed) or "does not apply", with an optional
  note on what backs the answer.
  - The text lives in the messages, in English and Arabic.
  - They describe management practices, not legal requirements, and the
    page says so: an obligation belongs in the requirements library
    (ADR-310) with its source.
- **Answers** (`health_self_answers`, RLS): append-only (tenant sessions
  may only read and insert), with who answered, when and against which
  question version. The latest per question counts.
  - Saving records an answer only when it changes, or when it confirms one
    more than 30 days old, so the history shows real changes.
  - Answers older than 12 months stop counting ("answer again").
  - Saving needs `org.settings.manage` and is audited
    (`health_index.self_assessed`).
- **In the index**:
  - Each dimension gains one measure, "Self-assessment": the mean answer
    as 0–100. It is marked SELF_ASSESSED and counted like the other
    measures of its dimension.
  - The dimensions table shows the measured and the self-assessed scores
    apart. A self-assessment 25 points or more above the records is
    flagged "well above the records".
  - The share of the evidence that is self-assessed is shown, and
    confidence cannot be high while more than half of it is.
- **Priority actions**: practices answered 0 or 1 join the ranking by
  score ("Put in place: …"). A dimension with no answers yet gets one
  "complete the self-assessment" item rather than a line per question.
- **Screens**: Health Index → "Answer or update the self-assessment"
  (`/health-index/assessment`), grouped by dimension, with progress, the
  last answer's author and date, and a mark on expired answers.
- Migration `20270416090000_health_self_assessment`: one table. Nothing
  removed.

## Business assumptions (recorded, not invented rules)

| ID   | Assumption                                                                                                                                                                                                                                    | Status                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| A-01 | One organization = one customer legal/commercial entity; branches and warehouses belong to exactly one organization.                                                                                                                          | Proposed               |
| A-02 | A user can belong to several organizations with different roles.                                                                                                                                                                              | Accepted (M1)          |
| A-03 | Self-service sign-up creates a new organization with the signer as Owner; joining an existing org is by invitation only.                                                                                                                      | Accepted (M1)          |
| A-04 | One base currency per organization; no multi-currency documents in the MVP.                                                                                                                                                                   | Proposed               |
| A-05 | Stock is owned at warehouse level; storage locations are optional sub-divisions.                                                                                                                                                              | Proposed               |
| A-06 | Negative stock is never allowed in the MVP.                                                                                                                                                                                                   | Accepted (requirement) |
| A-07 | Expiry is evaluated against the calendar date in the branch's time zone; stock expiring today is still usable today.                                                                                                                          | Proposed               |
| A-08 | ~~Inventory in transit is held in a per-organization transit warehouse.~~ Replaced by ADR-026: in-transit stock stays at the source warehouse with status IN_TRANSIT.                                                                         | Superseded             |
| A-09 | Nutrition values and allergen absence are never inferred; missing data is shown as unknown.                                                                                                                                                   | Accepted (requirement) |
| A-10 | Initial suggested roles (Owner, Administrator, Operations Manager, Procurement, Warehouse, Food Safety/Quality, Finance, Branch Manager, Read-only Analyst) are system templates per organization; permission sets are editable except Owner. | Proposed               |

## Open questions

| ID   | Question                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Needed by                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Q-01 | ~~Inventory valuation method~~ — **Decided:** moving weighted average per product × warehouse (ADR-021).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M3                        |
| Q-02 | ~~Target launch markets~~ — **Decided for VAT:** Saudi Arabia, Egypt and the GCC (ADR-037). Still open: allergen/label rules and data residency per market.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | M5 (labels), M8 (hosting) |
| Q-03 | Hosting provider and region / data-residency requirements. **Demo:** Render, Frankfurt (ADR-076); production still open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M8 (pilot)                |
| Q-04 | ~~Purchase approval policy~~ — **Decided:** two branch approvals, then head office (ADR-049); configurable per organization.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Q-05 | ~~Foreign-currency supplier invoices~~ — **Decided:** USD, EUR, SAR, EGP and the GCC currencies with exchange rates; reported in the base currency (ADR-050).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Q-06 | Which POS / accounting systems do pilot customers use (for import formats and exports)?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | M7                        |
| Q-07 | SSO (Google/Microsoft)? **2FA available:** optional authenticator-app sign-in (ADR-073); still open: SSO, and whether 2FA is required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | M1 (nice to know)         |
| Q-08 | ~~Attachments~~ — **Decided:** up to 3 MB per file, kept 3 years (ADR-051).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Q-09 | ~~Over-receipt tolerance~~ — **Decided:** 0 % (ADR-023); still configurable per organization.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Q-10 | Which email provider should send invitations, password resets and notifications? Until then there is **no self-service password reset**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M2 (before pilot)         |
| Q-11 | ~~Changeable base currency~~ — **Decided:** fixed at creation; documents in other currencies are converted to the base currency for all reporting (ADR-050).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Q-12 | ~~Count approval~~ — **Decided:** stock counts use the approval matrix like purchase orders, by value of differences; counter never approves (ADR-049).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Q-13 | ~~Product categories~~ — **Decided:** a tree of up to three levels with bulk upload (ADR-134).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M3                        |
| Q-14 | ~~Scope versus Foodics~~ — **Decided:** option C, full point of sale in scope (ADR-022, milestones POS1–POS5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —                         |
| Q-15 | ~~Payment provider and card terminals~~ — **Decided for Saudi Arabia:** acquirer mada terminals recorded on the till (ECR integration per acquirer when known), pay by QR with Moyasar (ADR-066). Other markets open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | POS3                      |
| Q-16 | ~~POS devices~~ — **Decided:** tablets, web app and mobile app from one installable web app; store apps by wrapping it (ADR-057). Printers: 80 mm via the browser until hardware is chosen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Q-17 | ~~First market for live POS sales~~ — **Decided:** Saudi Arabia; POS4 builds ZATCA Phase 2 first (ADR-064).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | POS4                      |
| Q-18 | ~~Delivery platforms~~ — **Decided:** HungerStation, Jahez and Keeta first, through one plug-and-play adapter design so any platform with the same concept is added as an adapter (POS5c).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | POS5                      |
| Q-19 | Store apps: the app id (permanent once published, e.g. `com.<company>.foodambassador`) and who owns the Apple and Google developer accounts (organization enrolment). Needed before the first store upload (ADR-061).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | POS1d release             |
| Q-20 | Payroll (HR4) — **Countries decided:** Saudi Arabia, Egypt and the GCC (same markets as VAT, ADR-037). **HR4a and HR4b built** with every rule (contributions, income tax, end of service) entered by the organization, dated, none preset (ADR-123, ADR-124); WPS / Mudad files wait for their specifications. Still open: confirmation of the rules to apply per country — social insurance (GOSI, Egypt NOSI, UAE GPSSA, Kuwait PIFSS, Bahrain SIO, Oman SPF, Qatar GRSIA) rates and caps for nationals and expatriates, wage protection files (Saudi Mudad, UAE WPS and others), end-of-service rules, Egyptian income tax — plus pay cycle and banks. Rules are entered as dated settings, not invented. | HR4                       |

### ADR-317 Regulatory Intelligence Center — Accepted (built)

Decision (2026-12-29, with the product owner): the regulatory step of
Phase 3. The requirements library (ADR-310) holds what the organization's
people entered from sources and a second person verified; the center turns
it into a working view. It never decides what a law requires, and nothing
in it is supplied by the system.

- **Every requirement now also records** when it applies from
  (`effective_on`) and its limitations (what it does not cover, or where it
  does not apply). Both count as what the requirement says: changing them
  returns it to draft for verification again. The assistant's
  `regulatory_requirements` tool returns both, and its prompt says to cite
  them.
- **Scope**: the countries of the organization's companies and branches,
  plus GCC when one is a member state (a membership fact, not a rule).
  Other jurisdictions appear once the library has requirements for them.
- **Coverage**: per jurisdiction, how many requirements are verified, due
  for verification and draft.
- **Search**: free text over code, title, text, authority, source and
  limitations, with jurisdiction, category and state filters. Each result
  shows jurisdiction, authority, source, effective date, verification date
  and state, and limitations.
- **Gap assessment**, from the library only, most serious first:
  - jurisdictions in scope with no requirements recorded;
  - verified requirements whose label checks fail on labels in use or
    waiting for review (ADR-311);
  - verified requirements with no control linked;
  - requirements due for verification;
  - drafts.

  The page says gaps show missing evidence or controls and do not judge
  whether the business complies.

- **Compliance action plan** (`compliance_actions`, RLS): from a gap, a
  manager adds an action with a suggested title, an owner (someone who
  manages food safety, notified with `COMPLIANCE_ACTION_ASSIGNED`) and a
  due date that is not in the past.
  - It closes as done or cancelled with a note; the database enforces the
    note, time and person.
  - A gap with an open action shows "in the action plan" instead of the
    form.
  - Audited `compliance_action.created`, `done` and `cancelled`.
- **Change alerts**: when a verified requirement is changed (back to
  draft) or retired, the other food safety managers are notified
  (`REQUIREMENT_CHANGED`), so what relied on it is looked at again. The
  page lists the library's changes of the last 30 days.
- **Not monitored**: publications by authorities. That needs an external
  regulatory feed, which is not connected, and the page says so.
- **Health Index** (ADR-315): a Regulatory measure, "Compliance actions on
  track": open actions not past their date. None open but some closed
  counts as on track; none ever is not assessed.
- **Where**: Food safety → Plans & documents, a tab beside the library
  (`/food-safety/regulatory`, `foodsafety.view`; acting needs
  `foodsafety.manage`). The menu keeps its size.
- **Not built**: product compliance assessments, halal, additive and
  import document checks, and HS codes. Each needs verified sources or data
  the app does not hold.
- Migration `20270417090000_regulatory_center`: two nullable columns and
  one table. Nothing removed.

### ADR-318 Product specifications — Accepted (built)

Decision (2026-12-30, with the product owner): the Food Safety & Quality
step of Phase 3 filled the gaps left against the brief's list. Most of it
already existed (HACCP, documents, audits, checklists, records,
non-conformances with CAPA and root cause, lab samples, supplier corrective
requests, complaints, equipment, traceability with recall and mock recall,
allergen labels). Missing were product specifications, pest control
monitoring, and food fraud and food defense assessments (ADR-319, ADR-320).

- **A specification** (`product_specifications`, RLS) is one version per
  product. It records:
  - description, allergen statement, storage conditions and packaging;
  - shelf life in days, with how it was set: validated, the supplier's or
    estimated. A shelf life needs its basis, and a validated one needs its
    evidence (study, lab results or supplier document).
- **Tested parameters** (`spec_parameters`): category (microbiological,
  chemical, physical, sensory, nutrition, other), name, unit, method, and a
  minimum, a maximum and/or a target or criterion in words ("absent in
  25 g"). At least one limit or criterion is required, and the minimum may
  not exceed the maximum. Every limit is the organization's own; none is
  suggested.
- **Approval**: only a draft changes, and whoever changes it becomes its
  writer. Someone else approves it with a note, and it must have at least
  one parameter. Approving supersedes the previous approved version, and
  the database allows one approved version per product and refuses
  self-approval.
- **New version**: copies the latest version, parameters included, as a
  draft (one open draft at a time).
- **The specification page** notes when its shelf life differs from the
  catalogue's.
- **Audited**: `specification.created`, `updated`, `parameter_added`,
  `parameter_removed`, `approved` and `version_started`.
- **Where**: Food safety → Plans & documents → Product specifications
  (`foodsafety.view`; writing and approving need `foodsafety.manage`).

### ADR-319 Pest control monitoring — Accepted (built)

Decision (2026-12-30, with the product owner): part of the Food Safety &
Quality step (see ADR-318).

- **Devices** (`pest_devices`, RLS): per branch, with a code, type (bait
  station, rodent trap, insect light, glue board, pheromone trap, other),
  location and check interval in days, from the organization's plan or
  contractor. Added and archived by the branch's food safety managers.
- **Checks** (`pest_checks`): an inspection of a device, or a sighting with
  no device. Each records the date (not in the future), activity (none,
  low, medium, high), the pest when there is activity, a note and whether
  the contractor did it. Anyone who records food safety at the branch can
  add one.
  - They are a record: tenant sessions may only insert, and later set only
    the link to a non-conformance raised from one.
  - The database requires a pest with any activity, and activity on a
    sighting.
- **The page** shows activity counts for 90 days, devices past their
  interval (never checked first), recent checks and devices.
- **High activity**: "Raise non-conformance" opens one from a check with
  activity (high activity → high severity, otherwise medium) and links it.
  Nothing is raised automatically.
- **Where**: Food safety → Daily records → Pest control.

### ADR-320 Food fraud and food defense assessments — Accepted (built)

Decision (2026-12-30, with the product owner): part of the Food Safety &
Quality step (see ADR-318).

- **An assessment** (`vulnerability_assessments`, RLS) is either food
  fraud (economically motivated) or food defense (deliberate harm), with a
  title and scope (materials, products, suppliers or sites).
- **Threat lines** (`vulnerability_lines`):
  - a category from a general list (fraud: substitution, dilution,
    adulteration, mislabelling, origin misrepresentation, counterfeit, grey
    market; defense: malicious contamination, tampering, unauthorised
    access, insider threat, sabotage, cyber; and other each);
  - the organization's description of the threat;
  - likelihood and impact from 1 to 5, controls, and optionally both
    scores after controls.

  The categories only sort the threats; the threats and scores are the
  organization's own judgement.

- **Scoring**: likelihood × impact, banded 1–4 low, 5–9 medium, 10–14 high
  and 15–25 critical. This is the app's default matrix, stated on every
  assessment.
- **Approval**: only a draft changes; whoever changes it becomes its
  writer. Someone else approves it with a note and a future review date.
  It needs at least one threat, and every high or critical threat needs
  its controls. The database enforces the approver and the review date.
- **Revision**: copies an approved assessment as a draft (one at a time),
  which supersedes it when approved. The list shows each assessment's
  highest risk before and after controls, and marks it when its review is
  due.
- **Audited**: `vulnerability_assessment.created`, `line_added`,
  `line_removed`, `approved` and `revision_started`.
- **Where**: Food safety → Plans & documents → Food fraud & defense.
- Migration `20270418090000_food_safety_programs` (ADR-318 to ADR-320):
  six tables. Nothing removed.

### ADR-321 Profitability tools: break-even, scenarios, investment cases, promotion effectiveness — Accepted (built)

Decision (2026-12-30, with the product owner): the Profitability
Management step of Phase 3. Costing, menu engineering, food cost, the branch
P&L, budgets and usage variance already existed. The transformation
assessment listed as missing: break-even, scenario planning, feasibility
and ROI calculators, and promotion effectiveness.

- **Actual base**: a branch's P&L (ADR-111) over the last three full
  months, as a monthly average.
  - Cost of sales and stock losses always move with sales, as do the
    expense groups marked so (delivery by default; each scenario can choose
    others). The rest is fixed.
  - Shown with its period and source: net sales, costs that move with
    sales, fixed costs, operating result, contribution margin, break-even
    sales and margin of safety.
  - With no sales recorded, the page says there is nothing to plan from and
    offers no scenario; nothing is filled in.
- **What-if scenarios** (`profit_scenarios`, RLS):
  - Changes: price %, volume %, food cost per unit % and monthly fixed
    cost, applied to the actual base. Sales move with price and volume;
    cost of sales with volume and unit cost; other variable costs keep
    their share of sales.
  - Each shows sales, result, the change in result and break-even, marked
    "forecast".
  - Ranges are checked: price from −90 % to +500 %, volume from −100 % to
    +1000 %.
  - Saving and archiving need `budgets.manage`; seeing needs `pnl.view`.
    Audited.
- **Investment cases** (`investment_cases`): amount invested, expected
  monthly profit change and months to assess, all entered, optionally based
  on a scenario. Shown: payback in months (none if not reached within the
  horizon or if the benefit is not positive), return over the horizon, and
  the present value at a yearly discount rate if one is entered (monthly
  compounding). No rate or benefit is supplied.
- **Promotion effectiveness** (Point of sale → Promotions, for people who
  see sales or the P&L):
  - Compares the promoted items' paid sales (units net of refunds, net
    sales, discount, and margin when every line has a cost) per day while
    the promotion ran, against the same number of days just before. Capped
    at 90 days.
  - Labelled a before-and-after comparison, not proof of cause.
- **Where**: Finance → Profit & loss → Profitability (a tab, so the menu
  keeps its size).
- Migration `20270419090000_profitability`: two tables. Nothing removed.

### ADR-322 Value Realization Center — Accepted (built)

Decision (2026-12-31, with the product owner): the last step of Phase 3.
The brief asks for one place where a customer sees whether the platform
earns its subscription, and requires estimated benefits, validated savings
and actual results to be told apart. They are kept in three columns and
never added together.

- **Estimated**:
  - improvement initiatives' expected monthly benefit (money, hours saved,
    or both), counted for each month of the period they ran;
  - the amounts agents recorded (ADR-252: credits requested, payouts
    claimed, stock saved), labelled "requested or claimed, not received",
    within the 24 months that report covers.
- **Validated**: an initiative's benefit confirmed by someone other than
  the person who entered it, with the evidence in words. The database
  refuses self-validation and validation without evidence. Hours count
  apart from money.
- **Actual**: how the records moved against the previous period of the
  same kind. It shows what changed and attributes it to nothing.
  - From the P&L in the base currency (other currencies are left out, and
    the page says so): net sales, food cost and gross margin as shares of
    sales, stock losses, operating result.
  - Compliance actions done (ADR-317), non-conformances closed, and the
    Health Index at the end of each period (ADR-315).
- **Subscription**:
  - the fees on issued statements for the period's months (ADR-147);
  - validated value as a multiple of the fees, within one currency only;
  - the estimated multiple shown apart as "not yet validated".

  With no charges, the page says so.

- **Initiatives** (`value_initiatives`, RLS):
  - categories follow the brief's list: food cost, procurement, waste,
    inventory carrying cost, revenue, gross margin, administrative time,
    compliance, operational risk, audit performance, other;
  - planned → running (start date) → ended (end date, not before the
    start);
  - a planned initiative counts nothing and cannot be validated;
  - audited `value_initiative.created`, `started`, `ended` and
    `validated`.
- **Reports**: any month (YYYY-MM) or year (YYYY), on screen and as a
  branded PDF (ADR-314). The PDF states on every page what is estimated,
  validated and actual.
- **Access**: settings managers (`org.settings.manage`), as it spans
  finance and compliance.
- **Where**: a tab beside the overview, the AI Control Tower and the Health
  Index (`/value`). The menu keeps its size.
- Migration `20270420090000_value_realization`: one table. Nothing removed.

### ADR-323 Recommendations and the Tasks & Approvals inbox — Accepted (built)

Decision (2026-12-31, with the product owner): the first step of Phase 4.
It is backlog item 5 of the transformation roadmap and is needed before the
Intelligence Hub and agent roles, which turn their findings into
recommendations. The brief (§12) asks that every recommendation follow one
form, and that insight lead to work that someone checks.

- **The form** (`recommendations`, RLS), the brief's 14 fields:
  - issue; evidence, in words, with optional links to pages in the app
    (relative paths only, never another site);
  - business impact; risk (low, medium, high, critical);
  - root cause, marked as a hypothesis unless the author says it is
    established;
  - recommended action; a responsible person, an agent, or both;
  - deadline; resources;
  - estimated benefit, labelled an estimate, with its currency;
  - success measure;
  - approval, implementation and effectiveness, each with who and when.

  It records where it came from (a person, a Health Index action, a
  regulatory change, an agent, value realization) and is numbered REC-.

- **Approval**:
  - someone other than the author approves or rejects it, with a reason;
  - owners and administrators (`org.settings.manage`) decide;
  - managers of settings, food safety or budgets propose;
  - the database refuses self-approval and refuses work before approval.
- **Implementation**:
  - the approved action is split into tasks, each with an owner and a date;
  - a task's owner sees it in their inbox and on the recommendation, even
    without access to the list, and marks it done;
  - implementation is done only when no task is open.
- **Effectiveness**: once done, someone other than the responsible person
  records whether it worked against the success measure, with the measured
  result and what the records show. A recommendation that did not work is
  recorded as not effective, not closed quietly.
- **Tasks & Approvals** (`/tasks`), for everyone:
  - my tasks;
  - recommendations to approve, those I am responsible for, and those done
    and awaiting a check;
  - counts of what needs attention and of agent proposals waiting, linked
    to their own pages, so nothing is decided twice in two places.
- **Notifications**: approval needed, approved with you responsible, and a
  task assigned to you.
- Nothing in a recommendation acts on the business by itself: people carry
  out the tasks.
- **Where**: tabs beside "Needs attention". The menu keeps its size.
- Migration `20270421090000_recommendations`: two tables. Nothing removed.

### ADR-324 Agent roles — Accepted (built)

Decision (2026-12-31, with the product owner): roadmap item 11, the brief's
§5 virtual management team. The brief's full list of 18 roles was not
available. The product owner approved a list of 18:

- seven named in the roadmap: Food Cost Controller, Procurement Manager,
  Culinary & Menu Consultant, Operations Manager, Marketing Manager, Product
  Development Manager, Business Development Consultant;
- eleven added to cover the brief's other areas: Food Safety, Quality,
  Regulatory Affairs, Supply Chain & Inventory, Production Planning,
  Finance, HR & Training, Customer Experience, Sustainability, Maintenance &
  Equipment, Data & Systems.

**What a role is**: configuration over existing parts, not a new agent or a
chat window. The catalogue is in code (`src/modules/agents/roles.ts`):

- **Agents**: the task agents it oversees. Each of today's 19 agents belongs
  to exactly one role (a test holds this). Five roles have none yet
  (Marketing, Product Development, Business Development, Quality,
  Maintenance) and work with analysis and drafting only.
- **Areas**: the pages it works with, each behind the permission a person
  needs to open it. A person sees a role only if they can see one of its
  agents or areas, and within it only the agents and areas they may see.
  Settings managers see all 18.
- **Approval rules**: each agent's own setting (suggest, draft, act within
  limits), shown in words. A role adds no authority. Financial, regulatory
  and irreversible steps wait for a person.
- **Recommendations** (ADR-323): a recommendation may name a role as
  responsible (`recommendations.owner_role`). The role shows those, plus
  those naming one of its agents.
- **Notes (memory)**: written by people who can see the role, labelled
  "provided by a person" rather than verified records. Archived by their
  author or a settings manager, never deleted.

**Per organization** (`agent_role_settings`, RLS, settings managers only):

- a custom name;
- a mandate in the organization's words;
- an accountable person, who must be an active member;
- whether the role is in use.

Changes are audited `agent_role.updated`, `note_added` and `note_archived`.

**Where**: Agents → Roles (`/agents/roles` and one page per role), a tab
in the Agents group. The menu keeps its size.

Migration `20270422090000_agent_roles` adds two tables and one nullable
column, and widens the recommendations check to accept a role as
responsible. Nothing is removed.

This is the base for the Intelligence Hub (roadmap item 12), which will
route a question to the roles that cover it.

### ADR-325 Intelligence Hub — Accepted (built)

Decision (2026-12-31, with the product owner): roadmap item 12, the brief's
§6. The Hub turns a request into one plan from the right agent roles
(ADR-324). That plan becomes a recommendation that a person approves,
tasks carry it out, and someone checks whether it worked (ADR-323).
Verified results feed the next plan.

**Without a language model.** No live assistant key is configured, and the
brief forbids presenting guesses as findings. So the Hub routes and
gathers but does not write or infer:

- **Routing**:
  - a person types a question, chooses a topic, or both;
  - a question alone is routed by its words (English and Arabic) to one
    of eight topics; with neither, every role is asked;
  - each topic asks a fixed list of roles in order. The brief's example
    holds: food cost asks the Food Cost Controller, Procurement Manager,
    Culinary & Menu Consultant and Operations Manager.
- **Each role's step** reports, from records in its area:
  - open agent proposals of its agents;
  - items needing attention whose page lies in its area;
  - open recommendations it is responsible for.

  Each finding is labelled "Record". The notes people keep for the role
  are added and labelled "Provided by a person". Notes alone do not count
  as finding something. A paused role is skipped and shown as paused.

- **The plan**:
  - which roles found something, and how many items;
  - the lead role, the first in order with findings;
  - a link that opens the recommendation form pre-filled: the question as
    the issue, the findings as evidence, a link back to the request, the
    lead role as responsible, and source "Intelligence Hub".

  A person completes the impact, risk, action and success measure. When
  nothing is found, the page says that nothing is recorded as open, not
  that all is well.

- **Follow-through**:
  - the request lists the recommendations written from it and their stage;
  - a later request on the same topic shows earlier Hub recommendations
    that someone has checked, effective or not, with the measured result.
- **Snapshots**: a request and its steps are stored as they were when
  asked. The application may insert them but never change them.
- **Access**:
  - anyone who can see at least one role;
  - the Hub asks only the roles, agents and areas the asker can see;
  - requests are private to the asker, and settings managers see all.
- **Where**: Agents → Intelligence Hub (`/agents/hub`). The menu keeps its
  size. Audited as `hub.asked`.

With a live assistant key, a later step can let the assistant read a
request's findings and draft the recommendation's wording. The same
labelling and the same human approval would apply.

Migration `20270423090000_intelligence_hub` adds two tables and lets
recommendations take source `HUB`. Nothing is removed.

### ADR-326 Agent role workspaces — Accepted (built)

Decision (2027-01-01, with the product owner): roadmap item 13, the brief's
§11. Each role's page (ADR-324) becomes its workspace, with the brief's five
parts, each built on an existing module and not on a new store:

- **Conversation**: "Ask this role" sends a question to the Intelligence Hub
  (ADR-325), asked of that role alone (`routed_by = ROLE`). It answers from
  the records in the role's area and its notes, with the same labels. No
  language model is used. The role lists the Hub requests it took part in:
  all of them for settings managers, the person's own for everyone else.
- **Tasks**: the open tasks of the role's open recommendations (ADR-323),
  with owner, due date and overdue marks. A task's owner can mark it done
  there.
- **Schedule**:
  - when each of its agents runs, in the organization's time zone;
  - an agent never set up shows no schedule, not a default;
  - what falls due, in date order: its recommendations and their tasks.
- **Documents**: files kept with the role, through the existing
  attachments (ADR-051): PDF or images up to 3 MB, scanned where a scanner
  is set up, kept three years.
  - Roles are configuration, not rows. So a role's files are keyed by a
    stable id derived from the organization and the role, and different
    for each organization.
  - Whoever can see the role can see and add its files.
- **Knowledge**: the role's notes, labelled as provided by a person.

Links at the top of the page jump to each part. The menu is unchanged.

Migration `20270424090000_role_workspaces` adds the attachment type
`AGENT_ROLE` and lets Hub requests be routed to one role. Nothing is
removed.

### ADR-327 Plan entitlements — Accepted (built)

Decision (2027-01-01, with the product owner): roadmap item 3 (brief §13),
built now because the Admin Control Center (item 14) depends on it. It had
been built before and was removed when the work was taken back to ADR-314.
The operator decides what each billing plan grants:

- **Modules**: which switchable modules (ADR-137) the plan includes.
- **Agents**: which task agents the plan includes.

**Storage**: on the plan, as what it leaves out (`excluded_modules`,
`excluded_agents`). Every plan saved before this, and every new plan, grants
everything until the operator unticks something. Prices stay operator data
(ADR-147); nothing is hard-coded.

**Effect on an organization on that plan**:

- A module left out is off everywhere the module switches already apply:
  menu, pages, REST API, OAuth, agent jobs, usage, the public pages that
  check a function. This goes through one helper (`effectiveDisabled`), so
  the organization's own switches and the plan's never diverge.
- Settings → Modules shows such a module as "Not in your plan", with its
  switches locked. Saving the page never stores the plan's limits as the
  organization's choice: the organization's earlier switches for that module
  are kept. When the plan grants it again, it comes back as the organization
  left it.
- An agent left out cannot be switched on, previewed or run now
  (`AGENT_NOT_IN_PLAN`), and the scheduler skips it. The agent settings page
  says "Not in your plan". Proposals and history already made are kept.

**Safety check**: the operator cannot leave out a module that a granted
function needs (for example, POS, which the kitchen report needs). The
pairs are named.

**Where**: the operator console (`/platform`), a "Grants" column in the
plans table with the two lists. Operator changes are logged like other plan
changes.

Migration `20270425090000_plan_entitlements` adds two columns with empty
defaults. Nothing is removed and no existing customer loses anything.

### ADR-328 Admin Control Center — Accepted (built)

Decision (2027-01-01, with the product owner): roadmap item 14, the brief's
§16. It is a read-only page for the platform operator (`/platform/control`),
behind the same check as the rest of the console: a listed address with
two-factor sign-in. It works across organizations and shows counts and
names, never an organization's business records.

- **Organizations**, for each:
  - plan, active members, agents switched on;
  - this month's agent runs and AI tokens;
  - the last recorded change;
  - what it switched off itself and what its plan leaves out (ADR-327).

  Totals on top.

- **Usage and AI**:
  - each metered measure this month and last month, across organizations;
  - the organizations with most AI use.

  The assistant runs on each organization's own provider key, so its cost
  is billed to that organization by its provider. The page shows tokens and
  invents no price.

- **Feature flags**: what each plan grants is set on the plans (ADR-327).
  Here the operator sees, per organization, the modules and functions it
  switched off and what its plan leaves out.
- **Security events**, new:
  - The auth layer records sign-ups, sign-ins (once the session exists,
    after the second factor where there is one), failed sign-ins, failed
    second factors, two-factor set up and turned off, password changes,
    and sessions signed out.
  - Each event keeps the account, or the typed address when no account
    matched; the network address; and a shortened browser description.
  - Recording never blocks or fails a sign-in; a problem is logged.
  - Events are kept 180 days and removed by a daily job
    (`security.purge`).
  - Stored in `security_events`: platform data with no organization. The
    tenant role has no grant, and row-level security has no policy, so a
    tenant connection reads nothing.
  - The page shows counts by kind for the last seven days (failures
    highlighted), repeated failures in the last 24 hours (three or more by
    address or network address), and the last 200 events, filterable by
    kind.
  - Below them: the last 100 access changes inside organizations from the
    audit trail (roles, members, invitations, API clients, OAuth grants,
    module switches), with organization and actor.

Linked from the operator console. Migration
`20270426090000_security_events` adds one table. Nothing is removed.

### ADR-329 Platform success metrics — Accepted (built)

Decision (2027-01-01, with the product owner): roadmap item 15, the brief's
§18. It is a read-only page for the platform operator (`/platform/metrics`),
behind the same two-factor check, linked from the Admin Control Center
(ADR-328). Every number is computed from records. The definitions live in
one place (`metrics-rules.ts`), are covered by tests and are printed at the
foot of the page:

- **First value**: the first business record, whichever comes first of the
  first stock posting and the first sale (a POS order or a posted sales
  import).
- **Activated**: first value within 30 days of the organization's creation.
  The rate counts only organizations whose 30 days have passed; newer ones
  are shown as still inside their window, not as failures.
- **Time to first value**: the median days from creation to first value.
- **Funnel**: organizations created, then those that posted stock,
  recorded a sale, approved an agent proposal, or are on a plan.
  Organizations not activated are listed, oldest first, so the operator can
  follow up.
- **Active in a month**: at least one recorded change in the audit trail,
  or metered use, in that month.
- **Retention**: of the organizations created in each of the last six
  months, the share active in each later month.
- **Monthly recurring fees**: the monthly fee of each active
  organization's current plan, per currency, before usage charges and tax.
  Prices are the operator's own (ADR-147); none is preset.
- **Billed**: the totals of statements issued for each month, per
  currency.
- **AI use per customer**: metered tokens per active organization this
  month, with tokens for each of the last twelve months. The cost is billed
  to each organization by its own AI provider, so no cost is invented.

No new tables; nothing is removed.
