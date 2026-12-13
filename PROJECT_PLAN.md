# Food Ambassador — Project Plan

Supplier → Procurement → Receiving & Quality → Inventory → Recipes & Production
→ Sales → Invoices & Settlements → Food Safety → Traceability → Analytics.

Delivery is one milestone at a time. A milestone is done only when its
acceptance criteria pass as automated tests and `pnpm check`,
`pnpm test:integration` and `pnpm test:e2e` are green.

## Milestone overview and dependencies

```
M0 Foundation repo ─► M1 Identity, tenancy, RBAC, i18n shell
                          │
                          ▼
                    M2 Inventory MVP ──────────────┐
                          │                        │
                          ▼                        ▼
                    M3 Procurement & receiving   M4 Recipes & food cost
                          │                        │
                          │                        ▼
                          │                  M5 Nutrition & allergens
                          ▼                        │
                    M6 Food safety & traceability ◄┘ (needs receipts + production links)
                          │
                          ▼
                    M7 Sales & finance (needs M3 receipts, M4 recipes)
                          │
                          ▼
                    M8 Analytics & pilot readiness
```

Point of sale (ADR-022), after M4:

```
M4 Recipes ─► POS1 Core ─► POS2 Floor & kitchen ─► POS4 Tax e-invoicing ─► POS3 Payments ─► POS5 Customer channels
```

A market goes live on the POS only after its e-invoicing work (POS4) passes.

| #       | Milestone                    | Depends on                       | Status                                                                                                                       |
| ------- | ---------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| M0      | Repository & architecture    | —                                | **Complete**                                                                                                                 |
| M1      | Application foundation       | M0                               | **Complete**                                                                                                                 |
| M2      | Inventory MVP                | M1                               | **Complete**                                                                                                                 |
| M3      | Procurement & receiving      | M2                               | **Complete**                                                                                                                 |
| M4      | Recipes & food cost          | M2 (M3 for purchase-based costs) | **Complete**                                                                                                                 |
| M5      | Nutrition & allergens        | M4                               | Complete (live lookup, label layouts open)                                                                                   |
| M6      | Food safety & traceability   | M2, M3, M4                       | **Complete**                                                                                                                 |
| M7      | Sales & financial workflows  | M3, M4                           | Complete                                                                                                                     |
| M8      | Analytics & pilot readiness  | M2–M7                            | Complete (go-live items open)                                                                                                |
| M9      | Central kitchen & B2B        | M4, M6                           | Complete                                                                                                                     |
| M10     | Integrations                 | M7                               | Framework complete (connectors open)                                                                                         |
| POS1    | Core                         | M4                               | ✅ Complete — POS1a menu, POS1b selling, POS1c cashier app, POS1d store app projects (publishing: Q-19)                      |
| POS2    | Floor & kitchen              | POS1                             | ✅ Complete — POS2a floor and tables, POS2b kitchen display                                                                  |
| POS3    | Payments                     | POS1, Q-15 (Saudi: decided)      | POS3a ✅; POS3b pay by QR with Moyasar built (Moyasar validation pending); terminal ECR per acquirer when known              |
| POS4    | Tax & e-invoicing            | POS1, Q-17 (Saudi Arabia)        | Built — POS4a simplified (reported) and POS4b standard B2B (cleared) documents; validation against the ZATCA sandbox pending |
| POS5    | Customer channels            | POS1–POS4                        | POS5a–POS5d done (native delivery adapters pending specs; online prepayment pending Moyasar)                                 |
| HR1–HR6 | People: HRIS to HR analytics | M1                               | ✅ Complete — WPS / Mudad bank files wait for specifications                                                                 |
| AgaaS   | Agents as a service          | M2–M9, POS                       | ✅ Complete — thirteen agents and the inbox tools, ADR-140 to ADR-257                                                        |

## Remaining (as of 2026-12-06)

Short checklist for development and deployment: docs/NEXT_STEPS.md.

Every milestone above is built, merged and covered by the full checks. What
is left needs outside access, a decision, or a go-live step — not more code
first.

**Built, waiting for outside access**

| Item                                                                                                                                           | What it needs                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| ZATCA e-invoicing validated against the live sandbox (POS4)                                                                                    | Network access to `gw-fatoora.zatca.gov.sa`               |
| Moyasar QR and online prepayment validated (POS3b, POS5e)                                                                                      | Network access to `api.moyasar.com` and a Moyasar account |
| Email: invitations, password reset, agent reminders and the weekly agent summary (ready, ADR-255), purchase orders by email, scheduled reports | Email provider (Q-10)                                     |
| SMS / WhatsApp campaigns and purchase orders by WhatsApp                                                                                       | A messaging provider and account                          |
| AI assistant, Ask your agents, agent explanations and investigations                                                                           | An organization's Claude key tested live                  |
| Live USDA nutrition lookup                                                                                                                     | A USDA key                                                |
| WPS / Mudad payroll bank files (HR4)                                                                                                           | Specifications or sample files                            |
| Native delivery-platform adapters (POS5c)                                                                                                      | Each platform's partner specification                     |
| Card terminal integration (POS3)                                                                                                               | The acquirer                                              |
| Store app publishing (POS1d)                                                                                                                   | Store accounts (Q-19)                                     |
| Market label layouts (M5)                                                                                                                      | Which markets' layouts are needed                         |

**Before go-live**

- Penetration test (docs/SECURITY_REVIEW.md); password reset needs the email provider.
- A scheduled job runner on the host (paid Render worker or cron, or `pnpm jobs:run` elsewhere): agent runs, reminders and health alerts depend on it.

**Waiting on a decision:** the features in "Parked for a later decision" below.

**Known gaps inside built modules** are listed per phase under "Not yet" in
IMPLEMENTATION_STATUS.md.

---

## M0 — Repository and architecture ✅

Acceptance criteria (all met — see IMPLEMENTATION_STATUS.md):

- [x] Reproducible setup: `pnpm install`, PostgreSQL via `docker compose up -d`, `.env.example`.
- [x] Next.js + TypeScript strict + Tailwind app builds for production.
- [x] Prisma 7 configured against PostgreSQL; client generation in `postinstall`.
- [x] Lint, format, typecheck, unit, integration (real DB) and E2E commands exist and pass.
- [x] Health endpoints: liveness and DB readiness (503 on failure, no detail leakage).
- [x] Shared infrastructure: validated env, redacting structured logger, typed errors, decimal math.
- [x] CI workflow running all checks against a PostgreSQL service.
- [x] Production Docker image builds and serves health endpoints.
- [x] Architecture, data model, decisions, plan and status documents.

---

## M1 — Application foundation ✅

### Scope

1. Database: `users` + auth tables, `organizations`, `organization_memberships`,
   `roles`, `role_permissions`, `membership_roles`, `branches`, `warehouses`,
   `storage_locations`, `audit_events`, `idempotency_keys`; composite tenant FKs;
   audit-table immutability trigger.
2. Authentication (Better Auth, ADR-007): sign-up, sign-in, sign-out, session
   expiry, password rules, rate limiting on auth endpoints.
3. Organization onboarding: sign-up creates org + Owner membership + system
   roles (A-03); invitation flow (create invite, accept as new/existing user).
4. Access control: permission catalogue in code, `authorize(ctx, permission, scope?)`,
   role management UI for Owner/Admin, last-owner protection.
5. Tenancy: `requireTenant(orgSlug)` resolving TenantContext from session +
   membership; tenant-scoped repositories; RLS spike (ADR-006) with a decision.
6. Branches, warehouses, storage locations: CRUD with archive (no delete once
   referenced), scoped permissions.
7. Localization: `ar`/`en`, RTL/LTR, language switcher persisted to profile,
   localized validation messages, dates and numbers.
8. Application shell: responsive navigation (desktop sidebar, mobile drawer),
   org switcher, user menu, loading/empty/error states, `error.tsx`/`not-found.tsx`.
9. Audit: writer used by membership, role and branch/warehouse changes; audit
   log list for admins.
10. Request ID propagation into logs.
11. Development seed: two clearly labelled **demo** organizations with users in
    different roles (for manual cross-tenant checks).

### Acceptance criteria

- **AC1.1** A new user can sign up, which creates their organization, Owner
  membership and the system roles; they land on that organization's home page.
- **AC1.2** A user can sign in and out; protected pages redirect to sign-in
  when there is no valid session; expired sessions are rejected server-side.
- **AC1.3** A user who belongs to organizations A and B can switch between
  them; a user who belongs only to A receives **404** for any `/o/{B}/…` page
  and any API/action targeting B's resources by ID — verified by automated
  cross-tenant tests for every M1 entity (branch, warehouse, location,
  membership, role, audit event).
- **AC1.4** Permission checks are enforced in services: a Read-only Analyst
  cannot create a warehouse even by calling the server action directly; a
  Branch Manager scoped to branch X cannot modify branch Y's warehouses.
- **AC1.5** The last Owner cannot be removed or demoted (including concurrent
  attempts).
- **AC1.6** Creating/updating/archiving branches, warehouses, locations,
  memberships and roles writes an audit event with actor, action and changes,
  in the same transaction; audit rows cannot be updated or deleted (DB test).
- **AC1.7** Switching to Arabic renders `dir="rtl"`, Arabic navigation and
  validation messages; English renders `dir="ltr"`; the choice persists.
- **AC1.8** All inputs are validated server-side with Zod; invalid input
  returns field errors, never a 500.
- **AC1.9** Duplicate form submission of "create warehouse" with the same
  idempotency key creates one warehouse.
- **AC1.10** CI green: format, lint, typecheck, unit, integration, build, E2E
  (sign-up → create branch → create warehouse → switch language → sign out).

### Acceptance results

| AC     | Status | Verified by                                                                                                                      |
| ------ | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| AC1.1  | ✅     | `organizations` via `createTenant` in every integration test; E2E `journey.spec.ts`                                              |
| AC1.2  | ✅     | `auth.int.test.ts` (password, expired session); E2E sign-out → redirect → sign-in returns to `next`; forged cookie test          |
| AC1.3  | ✅     | `tenancy/isolation.int.test.ts` (every M1 entity, RLS, composite FKs); E2E `tenancy.spec.ts` (404s, org switching)               |
| AC1.4  | ✅     | `access/access.int.test.ts` (analyst, branch- and warehouse-scoped users); E2E invitation test (analyst gets 404 on admin pages) |
| AC1.5  | ✅     | `access.int.test.ts` incl. concurrent mutual revocation (3 rounds)                                                               |
| AC1.6  | ✅     | `sites.int.test.ts` (audit rows per change, none on failure; UPDATE/DELETE/TRUNCATE rejected)                                    |
| AC1.7  | ✅     | E2E journey (dir/lang, Arabic nav, persists across reload); `i18n/messages.test.ts` (catalog parity)                             |
| AC1.8  | ✅     | Service tests (`VALIDATION_FAILED` with field keys); E2E field errors with values preserved                                      |
| AC1.9  | ✅     | `sites.int.test.ts` (sequential, 5 concurrent, key reuse rejected)                                                               |
| AC1.10 | ✅     | GitHub Actions run #1 green on all steps (commit `a02c39e`)                                                                      |

AC1.4 note: server actions only resolve the context and call the service, so
the service-level tests cover direct action calls.

---

## M2 — Inventory MVP ✅

Delivered: products/SKUs with barcodes (GS1 check digits), system and custom
units with product-specific conversions, lots with expiry/best-before, the
append-only ledger with a locked balance projection, opening balances,
adjustments, write-offs, transfers, quarantine/hold/reject/release, reversals,
stock counts, FEFO suggestions, inventory dashboard, stock and movement views,
CSV import (products, opening balances) and export (products, stock).
Scope refinements are recorded in DATA_MODEL.md §4 "Milestone 2
implementation notes" and ADR-016/017.

### Acceptance results

| Criterion                             | Status | Verified by (`src/modules/inventory/*.int.test.ts` unless noted)                                                                                         |
| ------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Balances always equal the ledger      | ✅     | `reconcileBalances()` asserted empty after every inventory and CSV suite                                                                                 |
| Posting is idempotent                 | ✅     | concurrent same-key submissions → one document; duplicate posting key → CONFLICT; same CSV file twice → refused                                          |
| No negative stock under concurrency   | ✅     | 12 concurrent write-offs against 5 units → exactly 5 succeed; DB CHECK rejects a direct negative update                                                  |
| No deadlocks                          | ✅     | concurrent transfers in opposite directions all succeed                                                                                                  |
| Unavailable stock cannot be issued    | ✅     | quarantined stock cannot be transferred; expired lot transfer → LOT_EXPIRED; available excludes quarantine                                               |
| Expiry boundary                       | ✅     | stock expiring today is usable, yesterday is expired (`rules.test.ts`, business date per time zone)                                                      |
| Release needs permission              | ✅     | warehouse role → FORBIDDEN; food-safety role releases; expired stock cannot be released                                                                  |
| Incompatible units rejected           | ✅     | `units.test.ts` + integration (litres for a kg product → INCOMPATIBLE_UNITS)                                                                             |
| Reversals restore exactly, once       | ✅     | reverse → balance restored; second reversal → CONFLICT; reversal of reversal → refused; concurrent reversals → one wins; used stock → INSUFFICIENT_STOCK |
| Counts with movements during counting | ✅     | movement between sheet creation and counting is not double-counted                                                                                       |
| FEFO ordering                         | ✅     | `rules.test.ts` (expiry → best-before → receipt; expired skipped) + suggestions query                                                                    |
| CSV import validation                 | ✅     | `csv.int.test.ts`: per-row errors, all-or-nothing (lots rolled back), duplicates, malformed/oversize files                                               |
| Scope and tenant isolation            | ✅     | warehouse-scoped user sees/posts only its warehouse; analyst read-only; other tenant gets NOT_FOUND; RLS hides ledger rows                               |
| End-to-end                            | ✅     | `tests/e2e/inventory.spec.ts`: full journey, CSV import/export, tenant-scoped export                                                                     |

## M3 — Procurement and receiving

Suppliers, requisitions + approvals, POs, partial/complete receiving, lot and
expiry capture, rejected/quarantined receipts, discrepancies, supplier
performance, landed cost allocation. Key AC: receiving creates correct ledger
entries exactly once, including partial receipts and rejected quantities.
Q-04 (approvals) and Q-09 (tolerance) are still open — defaults proposed in
DECISIONS.md.

**M3a — Stock valuation ✅ (delivered first, ADR-021):** moving weighted
average per product × warehouse on every ledger entry, cost-missing flag
(costs never guessed), revaluation documents, stock value report + CSV,
value on the dashboard, costs in movements and documents for users with
`inventory.valuation.view`, backfill of existing history.

**M3b — Suppliers, purchase orders, receiving ✅ (ADR-023):** suppliers and
supplier products with last price; purchase orders with optional approval
limit (author cannot approve); receiving with partial deliveries,
rejections with reasons, quarantine, lots/expiry, temperature for chilled
and frozen goods, over-receipt tolerance; receipt reversal; short close and
cancel; supplier scorecard; purchasing settings.

**M3c — ✅ complete:**

- ✅ Product categories (ADR-025), reorder levels with suggested draft
  orders, supplier price history, printable purchase order.
- ✅ Shipments with an in-transit stage (ADR-026): dispatch, receive with
  shortages, recall.
- ✅ Landed cost on receipts (ADR-028): by value or quantity, only stock still
  on hand is revalued, the rest shown as expensed.
- ✅ Purchase requisitions from branches (ADR-029): request, submit, order
  from a supplier in steps, reject, close, cancel.
- Moved out: PO email (needs Q-10); stock count templates (backlog).

## M4 — Recipes and food cost

Recipe versions, ingredients linked to products/sub-recipes, yields, waste,
portion cost, cost source + effective date, cost history. Key AC: costs are
reproducible from stored snapshots and recalculate correctly on cost or
version changes.

**M4a — Recipes, versions, costing ✅ (ADR-030, ADR-031):** dishes and
preparations, versions locked once active (database triggers), ingredients
from products or sub-recipes with waste, cycle prevention, standard costs
with effective dates, cost from stock average / last purchase / standard
with fallbacks and missing costs flagged, snapshots on activation and by
hand, cost history.

**M4b — Menu pricing and tools ✅ (ADR-032):** selling prices with history,
organization and per-dish food cost targets, food cost report with status
per dish and price for target, price simulator, bulk ingredient replacement
as new versions, method and printable recipe card.

## M5 — Nutrition and allergens

Sourced nutrition data, recipe calculation only with sufficient data,
allergen declarations with explicit unknown, cross-contact distinguished from
presence, versioned calculations, label approval workflow. Blocked on Q-02 for
market-specific label rules.

**M5a — Nutrition, allergens and labels ✅ (ADR-040):** 14 allergens per
product with CONTAINS / MAY CONTAIN / FREE FROM / UNKNOWN and history,
nutrition per 100 g/ml with source, second-person verification, recipe
roll-up per nutrient through sub-recipes (net quantities), allergen matrix,
labels generated only from complete verified data and approved by a second
person.

**M5b — Ingredient library ✅ (ADR-041):** imports from USDA FoodData
Central, Open Food Facts and Wikidata files (upload or `pnpm
library:import` for full downloads) with licence and provenance; a record
is used for a product as unverified database values, listed allergens only
where nothing is known, Arabic names only where missing.

**Open in M5:** live search of the sources from the app (needs the hosts
reachable to build and test it); market-specific label layouts (Q-02).

## M6 — Food safety and traceability

Temperature/hygiene records, checklists, non-conformance + CAPA, backward and
forward lot trace with explicit gap reporting, recall simulation and report.

**M6a — Traceability and recalls ✅ (ADR-033, ADR-034):** lot search, trace
back to supplier and receipt and forward to stock, shipments and movements,
gaps listed; recalls with scope by lot or supplier, simulation, live hold in
every warehouse through the ledger, goods in transit arriving on hold,
disposal or release, printable report.

**M6b — Food safety records ✅ (ADR-035):** monitoring points with limits,
temperature and pass/fail records (append-only, out of spec opens a
non-conformance), checklists with snapshotted answers, non-conformances
with root cause and corrective actions verified by a second person.

## M7 — Sales and financial workflows

Sales records/imports (idempotent), recipe-based consumption, supplier invoice
capture, 3-way match, supplier balances and settlements, accounting export
files. No live POS/ERP integration is claimed without testing against a real
interface.

**M7a — Sales import and consumption ✅ (ADR-036):** CSV sales per warehouse,
idempotent by external id, recipes exploded through sub-recipes with waste,
FEFO consumption through the ledger (cost of sales), all-or-nothing with
every problem listed, reversal from the import.

**VAT setup ✅ (ADR-037):** Saudi Arabia, Egypt and GCC presets with dated
rates, VAT number checks, prices incl./excl. VAT, VAT per imported sale line,
net prices in food cost, output-VAT summary.

**M7b — Supplier invoices ✅ (ADR-038):** invoices built from posted
receipt lines plus charges, matched against order price (tolerance) and
open received quantity, printed total checked, exceptions approved by a
second person, VAT per line at the invoice date, input VAT in the VAT
summary.

**M7c — Payables ✅ (ADR-039):** payments and supplier credit notes
applied to invoices (per invoice or earliest due first, rest on account),
void with reason, supplier balances and aging on any date, statements,
credit notes in input VAT, documents and journal CSV export with the
organization's own account codes.

## M8 — Analytics and pilot readiness

Stock/expiry, waste, supplier performance, food cost trends, branch
comparisons, exports, notifications; backups, restore drill, runbooks,
security review, pilot onboarding.

**M8a — Reports ✅ (ADR-042):** waste and stock differences at stock value
by reason, product and warehouse; actual food cost per branch from sales
imports fully inside the period; branch comparison including losses;
monthly food cost %; CSV downloads. (Stock/expiry: inventory dashboard, M2;
supplier performance: M3b.)

**M8b — Needs attention ✅ (ADR-043):** computed on request per user and
site: expired/expiring stock, quarantine, below minimum, approvals and
verifications waiting (never one's own), overdue supplier invoices, food
safety actions, active recalls; on the overview and its own page.

**M8c — Pilot readiness ✅ (ADR-044):** backup/restore scripts with checksum
and empty-target checks, integrity check, restore drill done, runbooks
(docs/OPERATIONS.md), security review with fixes (docs/SECURITY_REVIEW.md),
pilot onboarding checklist (docs/PILOT_ONBOARDING.md).

**Before go-live (open):** external penetration test, password reset
(Q-10), hosting and data residency (Q-03). Done since: optional two-step
sign-in (ADR-073) and a nonce-based Content Security Policy (ADR-074).

---

## M9 — Central kitchen and B2B (proposed)

Production planning from branch demand, production orders that consume
ingredients and produce lot-tracked batches, internal branch orders, and
external B2B customers with orders, delivery notes and sales invoices. Added
after a review of competitor capabilities.

**M9a — Production ✅ (ADR-045):** production orders consume ingredients
FEFO and put the output into stock as a lot at exactly their value, with
yield variance, expiry capped by the ingredients, lot genealogy both ways,
reversal from the order, and a plan from branch requisitions and reorder
levels in whole batches.

**M9b — Fulfilment and B2B ✅ (ADR-046, ADR-047):** branch requisitions met
from the central kitchen by FEFO-picked shipments; B2B customers, sales
orders, deliveries at cost, sales invoices with output VAT and margin,
receipts, customer balances and aging.

## M10 — Integrations

**M10a — Framework ✅ (ADR-048, docs/INTEGRATIONS.md):** connectors with
encrypted secrets shown once, signed inbound sales webhook through the sales
import with idempotency keys and a request log, outbound signed event
webhooks via a transactional outbox with retries and SSRF protection.

Next, one connector at a time: POS sales, accounting
bills (e.g. Xero), PO delivery by WhatsApp Business, invoice OCR with
mandatory human confirmation. A connector is listed as available only after
testing against the provider's real sandbox.

---

## POS1 — POS core

Split (ADR-057): **POS1a menu ✅** (categories, items from recipes or
products, combos, modifiers, channel and branch prices, availability);
**POS1b selling ✅** (registers, shifts, cash drawer, paid orders, receipts,
voids and refunds, stock use with shortfalls, cashier screen); **POS1c cashier app ✅** (installable on tablet and phone,
offline queue, sync); **POS1d store apps ✅** (Capacitor projects built in CI;
publishing needs developer accounts, Q-19).

Sellable menu (categories, items, modifiers, combos) linked to recipes;
prices per branch and channel; order engine (dine-in, takeaway, delivery);
cashier app as an installable web app with an offline order queue and
idempotent sync; shifts, cash drawer open/close and cash counts; receipts;
voids and refunds with permissions and reasons; each paid order consumes
stock through its recipes via the ledger. Payments recorded as cash or
"external card terminal" until POS3.

## POS2 — Floor and kitchen

Split (ADR-062): **POS2a floor and tables ✅** (floors, tables, checks with
seats, courses and notes, hold and fire, void with waste, move, merge, pay
by items, seats or evenly); **POS2b kitchen display ✅** (stations, routing,
bump times, ready status to waiter and cashier).

Floor plans and tables, waiter app, course and seat handling, split and
merge bills, kitchen display with station routing and bump times, order
status to the cashier.

## POS3 — Payments

Payment provider integration (Q-15): card terminals, wallets, refunds,
tips, settlement reports and reconciliation against orders. No card data
stored by Food Ambassador.

## POS4 — Tax and e-invoicing

VAT rules per item and branch, tax-inclusive/exclusive prices, simplified
and standard tax invoices, credit notes, and the e-invoicing integration of
the first market (Q-17): for Saudi Arabia, ZATCA Phase 2 (device onboarding,
signed invoices, QR codes, reporting/clearance). Tested against the
authority's sandbox before any live use.

## POS5 — Customer channels

Customers and consent, loyalty points, coupons, discounts and timed
promotions, gift cards (as a stored-value liability), online ordering
website, self-order kiosk, and delivery-platform order intake (Q-18).

- **POS5a (done, ADR-067):** timed promotions on items and categories,
  coupons, manual order discounts with a reason (`pos.discount`), VAT on
  the discounted amount, shown on receipts and shift reports.
- **POS5b (done, ADR-068):** customers and consent, loyalty points, gift cards.
- **POS5c (built, ADR-069):** delivery-platform intake — HungerStation, Jahez, Keeta and others through plug-and-play adapters; native adapters wait on each platform's partner specification. Payout reconciliation of their settlement statements (ADR-075).
- **POS5d (done, ADR-070):** online ordering page and self-order kiosk.
- **POS5e (built, ADR-071):** online prepayment (Moyasar validation pending), pick-up times, promotions on the guest page, manual ready and hand-over.

---

## Prioritized backlog (next items)

| Pri | Item                                                                   | Milestone | Depends on |
| --- | ---------------------------------------------------------------------- | --------- | ---------- |
| ✅  | Stock valuation — moving weighted average (ADR-021)                    | M3a       | done       |
| ✅  | Suppliers and supplier products                                        | M3b       | done       |
| ✅  | Purchase orders with approval limit (Q-04 default); requisitions → M3c | M3b       | done       |
| ✅  | Goods receipts: partial, rejected, quarantined; posting via ledger     | M3b       | done       |
| ✅  | In-transit transfers (ADR-026)                                         | M3c       | done       |
| ✅  | Purchase requisitions from branches (ADR-029)                          | M3c       | done       |
| ✅  | Landed cost allocation (ADR-028)                                       | M3c       | done       |
| P1  | Email provider for invitations and password reset (Q-10)               | M3        | decision   |
| P2  | Searchable product picker for large catalogs                           | M3        | —          |
| ✅  | Product categories (Q-13 default, ADR-025)                             | M3c       | done       |
| ✅  | Par levels + suggested order quantities                                | M3c       | done       |
| ✅  | Supplier item price history                                            | M3c       | done       |
| P2  | Stock count templates (see Parked for a later decision)                | M3        | decision   |
| ✅  | Margin alerts, price simulator, bulk ingredient replace                | M4b       | done       |
| ✅  | Credit notes for short/rejected deliveries (ADR-039)                   | M7c       | done       |
| P3  | Installable PWA with offline counting; native apps                     | backlog   | —          |

## Parked for a later decision

Features from the Supy and Foodics capability reviews (2026-10-29) that are
not built, or only partly built, checked against the code on 2026-11-29.
None is planned yet: each waits for a decision on whether it is wanted and,
where named, which provider. Connectors are added only after testing them
with a real account (ADR-048).

| Feature                                 | Today                                                                | Decision needed                                             |
| --------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| Saved count templates                   | Count sheets are generated from balances each time                   | Wanted? Which lists (by shelf, by category, by frequency)   |
| Quick spot checks                       | Only full count sheets                                               | Wanted? Spot checks with or without approval                |
| Theoretical vs actual usage report      | Losses and count differences are reported, not compared with recipes | Wanted? Per product, per branch, which period               |
| Import purchase-order lines from a file | Lines are added one by one or from reorder suggestions               | Wanted? File format (Excel or CSV)                          |
| Menu groups per device                  | Every till sees the branch's whole menu                              | Wanted? Groups per register or per kiosk                    |
| Email purchase orders to suppliers      | Orders and requests for quotation are PDFs; no email is sent         | Email provider (Q-10), then test it with the account        |
| Send purchase orders by WhatsApp        | No WhatsApp provider connected                                       | WhatsApp provider and account                               |
| Read supplier invoices from photos      | Invoices are typed in                                                | OCR or document-reading provider, cost per page, languages  |
| Live Foodics connector                  | Sales come from imports or this platform's own till                  | Wanted, given the own point of sale? Foodics partner access |
| Xero connector                          | Generic accounting CSV export and journal                            | Accounting system(s) customers use (Q-06), then an account  |
| App marketplace                         | Partners connect through the REST API, OAuth and MCP; no listing     | Wanted? Who may list apps and who approves them             |

## Top risks

| Risk                                                         | Mitigation                                                                                   |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Cross-tenant data leak                                       | 3 isolation layers (ADR-006), cross-tenant tests per entity, no shared caching (ADR-004)     |
| Inventory drift / double posting under concurrency           | Ledger + locked projection + posting-key UQ + CK constraints + reconciliation test (ADR-005) |
| Wrong valuation method chosen late                           | Decided (ADR-021); every ledger entry stores unit cost and value change                      |
| Floating-point errors in cost/money                          | Decimal-only policy enforced in helpers and schema types (ADR-003)                           |
| Regulatory liability for nutrition/allergen labels           | Explicit unknown status, human approval gate, market rules per Q-02                          |
| Framework churn (Next 16 conventions differ from older docs) | Pin versions; consult bundled docs in `node_modules/next/dist/docs`                          |
| Scope creep from many modules                                | Strict milestone gating; acceptance criteria before implementation                           |

## HR (ADR-079)

| Phase | Scope                                                                                                        | Status    |
| ----- | ------------------------------------------------------------------------------------------------------------ | --------- |
| HR1   | HRIS: employees, departments, reporting line, documents with expiry, HR overview, capability map             | ✅ Built  |
| HR2   | Time and attendance (shifts, rosters, clock-in), leave with approvals (HR automation), onboarding checklists | ✅ Built  |
| HR3   | Recruitment (vacancies, applicants), workforce planning (positions and headcount per branch)                 | ✅ Built  |
| HR4   | Payroll: salary, allowances, deductions, GOSI / social insurance, WPS, end of service                        | ✅ Built¹ |
| HR5   | Performance, engagement, learning (training and food-handler certificates)                                   | ✅ Built  |
| HR6   | HR analytics: turnover, attendance, labour cost against sales                                                | ✅ Built  |

¹ Payroll uses rules the organization enters (Q-20); WPS / Mudad bank files wait for specifications or sample files.
