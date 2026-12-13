# Next steps — development and deployment

Recorded 2026-12-06, after ADR-241. Every planned milestone is built,
merged and covered by the full checks (`pnpm check`, `pnpm test:integration`,
`pnpm test:e2e`). What is left needs outside access, a decision, or a go-live
step. The detailed lists stay in PROJECT_PLAN.md ("Remaining" and "Parked for
a later decision") and IMPLEMENTATION_STATUS.md ("Not yet" per phase); this
note is the short checklist to pick up from.

## 1. Deployment (before go-live)

- [ ] **Job runner on the host.** Agent runs, reminders, health alerts, the
      daily digest and webhooks depend on it. Run `pnpm jobs:run` every minute
      (cron) or `pnpm jobs:run --watch` as a paid Render background worker — see
      docs/OPERATIONS.md, "Background jobs". The free demo has no worker.
- [ ] **Daily database check:** `pnpm db:verify` from cron, alert on a
      non-zero exit (docs/OPERATIONS.md).
- [ ] **Production settings** (`.env.example`): `DATABASE_URL`, `APP_URL`,
      `AUTH_SECRET`, `INTEGRATION_ENCRYPTION_KEY`, `TRUSTED_PROXY_HOPS`,
      `PLATFORM_ADMIN_EMAILS`, `CLAMAV_URL` (file scanning), `USDA_FDC_API_KEY`.
      Generate new secrets for production; never reuse the demo's.
- [ ] **Production service and database.** render.yaml describes the demo
      (`food-ambassador-demo`, deploying the `milestone-0-foundation` branch);
      create separate production services, database plan and backups.
- [ ] **Penetration test** (docs/SECURITY_REVIEW.md). Password reset can
      only be tested once the email provider is connected.
- [ ] **Pilot onboarding** for the first customers (docs/PILOT_ONBOARDING.md).

## 2. Built, waiting for outside access

| Item                                                                    | What it needs                                   |
| ----------------------------------------------------------------------- | ----------------------------------------------- |
| ZATCA e-invoicing validated against the live sandbox                    | Network access to `gw-fatoora.zatca.gov.sa`     |
| Moyasar QR and online prepayment                                        | Network access to `api.moyasar.com` and account |
| Email: invitations, password reset, reminders, purchase orders, reports | An email provider (Q-10)                        |
| SMS / WhatsApp campaigns, purchase orders by WhatsApp                   | A messaging provider and account                |
| AI assistant, Ask your agents, agent explanations and investigations    | An organization's Claude key tested live        |
| Live USDA nutrition lookup                                              | A USDA key                                      |
| WPS / Mudad payroll bank files (HR4)                                    | Specifications or sample files                  |
| Delivery-platform adapters (POS5c)                                      | Each platform's partner specification           |
| Card terminal integration (POS3)                                        | The acquirer                                    |
| Store app publishing (POS1d)                                            | Store accounts (Q-19), docs/MOBILE_RELEASE.md   |
| Market label layouts (M5)                                               | Which markets' layouts are needed               |

Connectors are switched on only after testing with a real account (ADR-048).

## 3. Waiting on a product decision

No provider needed — decide whether wanted, then build:

- [ ] Saved count templates
- [ ] Quick spot checks
- [ ] Theoretical vs actual usage report
- [ ] Import purchase-order lines from a file (Excel or CSV)
- [ ] Menu groups per till or kiosk
- [ ] App marketplace (who may list apps, who approves)

Needs a provider first:

- [ ] Email purchase orders to suppliers
- [ ] Send purchase orders by WhatsApp
- [ ] Read supplier invoices from photos (OCR provider)
- [ ] Live Foodics connector
- [ ] Xero connector (Q-06)

## 4. Suggested order

1. Job runner and production settings (nothing scheduled works without it).
2. Email provider (unlocks password reset, invitations, reminders, the pen test).
3. Network access for ZATCA and Moyasar, then validate in their sandboxes.
4. Penetration test, then pilot onboarding.
5. Parked features, as decided.
