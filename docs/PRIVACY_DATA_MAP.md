# Personal data map

Where Food Ambassador keeps personal data, for an organization's privacy
review (for example under Saudi PDPL or GDPR). It describes what the
software stores; whether a given use is lawful is for a qualified person to
judge. Generated from the database schema on 2026-12-27 (ADR-318); update it
when a model with personal data is added.

| Who                       | Data                                                                                | Where (table)                                                      | Notes                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| App users                 | Name, email, password hash; sign-in sessions                                        | `users`, `accounts`, `sessions` (IP address, user agent)           | Two-factor sign-in available; required for the platform operator                          |
| Invited people            | Email                                                                               | `invitations`                                                      | Expire; revoked when replaced                                                             |
| Guests (POS customers)    | Name, phone, email, marketing consent                                               | `pos_customers`, `consent_records`                                 | Erasing anonymizes the guest and keeps the ledger; consent history holds no personal data |
| Guests at a table or door | Phone (tab), phone and address (home delivery)                                      | `pos_tabs.guest_phone`, `home_deliveries`                          | Kept with the order                                                                       |
| Business customers (B2B)  | Contact email, phone, address                                                       | `customers`                                                        | Business contacts                                                                         |
| Suppliers                 | Contact email, phone, address                                                       | `suppliers`                                                        | Business contacts                                                                         |
| Employees                 | Contact details, nationality, national ID; HR records, attendance, leave, documents | `employees` and the HR tables                                      | Visible by role and branch scope                                                          |
| Employees' pay            | Salary items, payroll lines, bank account                                           | `employee_salary_items`, `payroll_lines`, `employee_bank_accounts` | The IBAN is stored sealed (encrypted) with only its last four digits readable             |
| Job candidates            | Email, phone                                                                        | `candidates`                                                       | Recruitment module                                                                        |
| Notification recipients   | Email                                                                               | `notification_preferences`                                         | Per person's settings                                                                     |

Safeguards that apply across these tables:

- Every tenant table is isolated per organization by row-level security.
- The audit log records who changed what but keeps no guest contact details,
  so it outlives an erasure.
- The AI assistant's tools return business figures only, never guest, staff
  or contact details (ADR-122).
- Campaign messages go only to guests whose current consent is "yes"; each
  message carries an unsubscribe link, and withdrawal is recorded (ADR-318).
