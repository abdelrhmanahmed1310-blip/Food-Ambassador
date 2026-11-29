# Food Ambassador

Multi-tenant SaaS for end-to-end food operations: procurement, receiving,
inventory, recipes and food cost, nutrition and allergens, food safety,
traceability, point of sale, sales/invoice workflows and analytics.

> **Status:** Milestones 0–9 complete — on top of the M1
> foundation (sign-in, organizations, roles, sites, audit, Arabic/English):
> products, units and conversions, lots and expiry, an append-only stock
> ledger, opening balances, adjustments, write-offs, transfers, quarantine and
> release, reversals, stock counts, FEFO, dashboard, CSV import/export.
> Milestone 3 added **stock valuation** (moving weighted average) and
> **purchasing**: suppliers, branch requisitions, purchase orders with an
> optional approval limit, receiving with rejections, quarantine, lots and
> temperatures, landed cost, reorder levels with suggested orders, and
> shipments between warehouses with an in-transit stage. Recipes and food
> cost (M4): recipes and sub-recipes with versions, waste, yields and costs
> from stock averages, purchase prices or standard costs with stored cost
> history; selling prices, food cost targets and report, price simulator,
> bulk ingredient replacement and printable recipe cards. Milestone 6 adds
> lot traceability with gap reporting and recalls (simulation, live hold in
> every warehouse, disposal or release), temperature and hygiene records
> against limits, checklists, and non-conformances with corrective actions
> verified by a second person. Milestone 7 adds sales import from CSV that
> uses up stock through recipes (first-expiring lots first, cost of sales)
> and a VAT setup for Saudi Arabia, Egypt and the GCC (dated rates, VAT per
> sale line, net prices in food cost), supplier invoices matched against
> orders and receipts with input VAT, and payables: payments, credit notes,
> supplier balances and aging, statements and accounting export files.
> Milestone 5 adds nutrition values and the 14 allergens per product with
> second-person verification, recipe nutrition and allergens through
> sub-recipes, an allergen matrix, labels approved by a second person, and
> an ingredient library imported from USDA FoodData Central, Open Food Facts
> and Wikidata. Milestone 8 adds reports (waste and stock differences,
> actual food cost per branch, branch comparison and trends, CSV), a "needs
> attention" list, and pilot readiness: backups with a tested restore, an
> integrity check, runbooks and a security review
> ([docs/OPERATIONS.md](docs/OPERATIONS.md),
> [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md),
> [docs/PILOT_ONBOARDING.md](docs/PILOT_ONBOARDING.md)). Milestone 9 adds central kitchen production: batches that consume
> ingredients first-expiring-first and enter stock as lots at their exact
> value, with lot genealogy and a production plan from branch requests,
> branch requests fulfilled from the kitchen, and B2B sales: customers,
> orders, deliveries at cost, invoices with VAT, receipts and balances. The
> point of sale has started: a menu (POS1a) and selling (POS1b) — registers,
> shifts with cash counts, a cashier screen for tablet, phone and browser,
> paid orders that use stock through recipes, voids, refunds, X/Z reports and
> 80 mm receipts — and an installable cashier app (POS1c) that keeps selling
> without a connection and sends its queued orders when back online, with
> Android and iOS store app projects (POS1d, [docs/MOBILE_RELEASE.md](docs/MOBILE_RELEASE.md)), then tables, checks and
> kitchen screens (POS2), card payments with settlement matching and pay by
> QR (POS3, Moyasar — not yet validated against Moyasar), ZATCA Phase 2
> simplified invoices (POS4a — not yet validated against ZATCA), and
> discounts: timed promotions, coupons and manual discounts (POS5a), customers with loyalty points and gift cards (POS5b), delivery platform orders (POS5c, [docs/DELIVERY.md](docs/DELIVERY.md)), and online ordering and self-order kiosks (POS5d). See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

| Document                                                   | Contents                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| [PROJECT_PLAN.md](PROJECT_PLAN.md)                         | Milestones, dependencies, acceptance criteria, backlog, risks |
| [ARCHITECTURE.md](ARCHITECTURE.md)                         | Module boundaries, security model, structure                  |
| [DATA_MODEL.md](DATA_MODEL.md)                             | Entities, constraints, inventory invariants, formulas         |
| [DECISIONS.md](DECISIONS.md)                               | ADRs, assumptions, open questions                             |
| [docs/SUPY_FEATURE_MAP.md](docs/SUPY_FEATURE_MAP.md)       | Supy capability review and gap analysis                       |
| [docs/FOODICS_FEATURE_MAP.md](docs/FOODICS_FEATURE_MAP.md) | Foodics capability review and POS scope                       |
| [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)       | What is done, in progress and not started                     |

## Requirements

- Node.js 22 (`.nvmrc`) and pnpm 10 (`corepack enable`)
- PostgreSQL 16 — via Docker Compose (below) or a local installation

## Getting started

```bash
corepack enable
pnpm install                 # also generates the Prisma client
cp .env.example .env         # then set AUTH_SECRET (openssl rand -base64 48)
docker compose up -d         # PostgreSQL with dev + test databases
pnpm db:deploy               # apply migrations
pnpm db:seed                 # optional: [DEMO] organizations and users
pnpm dev                     # http://localhost:3000
```

Sign up at `/sign-up` to create your own organization, or sign in with a seeded
demo account. All demo accounts use the password `demo-password-123` (override
with `SEED_PASSWORD` when seeding):

| Email                    | Organization         | Role                                 |
| ------------------------ | -------------------- | ------------------------------------ |
| `owner@nile.demo.test`   | [DEMO] Nile Kitchens | Owner                                |
| `manager@nile.demo.test` | [DEMO] Nile Kitchens | Branch Manager (Cairo Downtown only) |
| `analyst@nile.demo.test` | [DEMO] Nile Kitchens | Read-only Analyst                    |
| `owner@gulf.demo.test`   | [DEMO] Gulf Catering | Owner                                |
| `admin@gulf.demo.test`   | [DEMO] Gulf Catering | Administrator                        |

`[DEMO] Gulf Catering` also runs a demo burger restaurant (`[DEMO] Olaya
Burgers`): menu, a till with an open shift (POS → TILL1 → Open till), eight
tables, a drinks promotion, loyalty points, an online ordering page and a few
sample orders that fill the overview dashboard. Its five `[DEMO]` staff have the clock-in PIN `1234`; the
branch tablet link is under HR → Attendance → Clock-in setup.

Each demo organization also gets three `[DEMO]` products and opening stock,
including an expired and a soon-expiring milk lot. The seed is idempotent and
refuses to run with `NODE_ENV=production`.

**Invitations** produce a one-time link that the inviter copies and shares; no
email is sent yet (DECISIONS.md ADR-012).

### Database role requirements

The first migration creates the `fa_tenant` role used for row-level security
and grants it to the role running the migration. Run migrations with **the
same database role the app connects with** (`DATABASE_URL`), and give that
role `CREATEROLE` for the first run (ADR-013). A local superuser works as is.

## Commands

| Command                        | Purpose                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                     | Development server                                                                                                                 |
| `pnpm build` / `start`         | Production build / serve it                                                                                                        |
| `pnpm lint`                    | ESLint (zero warnings allowed)                                                                                                     |
| `pnpm format` / `format:check` | Prettier write / verify                                                                                                            |
| `pnpm typecheck`               | Next route typegen + `tsc --noEmit`                                                                                                |
| `pnpm test`                    | Unit tests (Vitest)                                                                                                                |
| `pnpm test:integration`        | Integration tests against `TEST_DATABASE_URL`: empties and rebuilds it from the migrations first (`TEST_DB_KEEP=1` keeps the data) |
| `pnpm test:e2e`                | Playwright against the production build and `TEST_DATABASE_URL` (run `pnpm build` first)                                           |
| `pnpm check`                   | format:check + lint + typecheck + unit tests + build                                                                               |
| `pnpm db:generate`             | Regenerate the Prisma client                                                                                                       |
| `pnpm db:migrate`              | Create/apply a migration in development                                                                                            |
| `pnpm db:deploy`               | Apply committed migrations (CI/production)                                                                                         |
| `pnpm db:seed`                 | Insert [DEMO] data (development only, idempotent)                                                                                  |
| `pnpm db:backup [dir]`         | Checksummed backup of `DATABASE_URL` (docs/OPERATIONS.md)                                                                          |
| `pnpm db:restore <dump> <url>` | Restore into an empty database, then verify                                                                                        |
| `pnpm db:verify`               | Integrity check: RLS, balances and values vs. ledger, migrations                                                                   |
| `pnpm library:import …`        | Import a full food-database download into one organization's ingredient library (below)                                            |
| `pnpm jobs:run`                | Run the background job worker once (`--watch` to loop); see docs/OPERATIONS.md                                                     |
| `pnpm integrations:deliver`    | Send due outbound webhooks once (`--watch` to loop); see docs/INTEGRATIONS.md                                                      |
| `pnpm attachments:purge`       | Delete attachment contents past their 3-year retention (daily job)                                                                 |

Integration and E2E tests create uniquely named data and never reset the
database, so they can be re-run against the same test database.

### Ingredient library downloads

Small files (up to 900 KB) are uploaded under Catalog → Ingredient library.
Full downloads are imported from the command line, in parts of 2,000
records; re-running skips parts already imported:

```bash
NODE_OPTIONS=--max-old-space-size=8192 pnpm library:import \
  --org <organization-slug> --user <member-email> --source USDA_FDC FoodData_Central_foundation_food_json.json
```

Sources: `USDA_FDC` (FoodData Central JSON downloads from
fdc.nal.usda.gov/download-datasets, CC0), `OPEN_FOOD_FACTS` (product JSON or
the JSONL dump from world.openfoodfacts.org/data, ODbL — keep the
attribution, and share-alike applies to a database you publish from it),
`WIKIDATA` (entity JSON, CC0). The member needs `nutrition.manage`.

## Environment variables

See [.env.example](.env.example). Never commit `.env` files or real secrets.

| Variable                          | Required | Description                                                                                                          |
| --------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                    | yes      | PostgreSQL connection for the app and the Prisma CLI                                                                 |
| `AUTH_SECRET`                     | yes      | 32+ character secret for session signing                                                                             |
| `APP_URL`                         | prod     | Public base URL (default `http://localhost:3000`); used for auth origin checks and invitation links                  |
| `TRUSTED_PROXY_HOPS`              | no       | Reverse proxies in front of the app (default `1`; `0` if exposed directly) — see ADR-014                             |
| `TEST_DATABASE_URL`               | tests    | Separate database for integration/E2E tests; its name must end in `_test`, as it is emptied on every integration run |
| `LOG_LEVEL`                       | no       | `fatal` · `error` · `warn` · `info` (default) · `debug`                                                              |
| `SEED_PASSWORD`                   | no       | Password for seeded demo users                                                                                       |
| `INTEGRATION_ENCRYPTION_KEY`      | prod     | 32 random bytes, base64; encrypts connector secrets (derived from `AUTH_SECRET` if unset)                            |
| `CLAMAV_URL`                      | no       | ClamAV daemon for attachment scanning, `tcp://host:3310`; unset = files marked "not virus-checked"                   |
| `INTEGRATIONS_ALLOW_PRIVATE_URLS` | no       | `1` lets outbound webhooks call http and private addresses — development only (default `0`)                          |

## Deployment

The `Dockerfile` builds a standalone Next.js server running as a non-root user
with a container health check:

```bash
docker build -t food-ambassador .
docker run -p 3000:3000 \
  -e DATABASE_URL=postgresql://... -e AUTH_SECRET=... -e APP_URL=https://app.example.com \
  food-ambassador
```

**Hosted demo (Render, ADR-076, ADR-163).** `render.yaml` describes a demo
instance: in Render choose New → Blueprint, connect this repository and apply.
Render creates the database and the web service, generates `AUTH_SECRET`,
runs the migrations before each deploy, and serves the app at its
`onrender.com` address. It loads no `[DEMO]` data: sign up at `/sign-up` and
create an organization. To empty an existing demo database, open the web
service's Shell in Render and run
`./node_modules/.bin/prisma migrate reset --force` (it drops every table and
re-applies the migrations; nothing can be recovered). Demo only: keep real
customer data off it.

Before starting a new version, run `pnpm db:deploy` from a checkout of the same
commit against the target database (the runtime image does not contain the
Prisma CLI). Serve over HTTPS so session cookies are marked `Secure`
(enabled automatically when `APP_URL` starts with `https://`). Use
`/api/health` for liveness and `/api/health/ready` for readiness probes.
