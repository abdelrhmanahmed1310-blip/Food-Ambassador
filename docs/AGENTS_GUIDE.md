# Agents guide for a pilot

How to bring the agents (AgaaS, DECISIONS.md ADR-140 to ADR-185) into use
at one pilot customer. Do it after the master data in
docs/PILOT_ONBOARDING.md is in place: agents read the organization's own
records and judge nothing without them. Every agent is off until a settings
manager switches it on.

## Principles to explain to the customer

- **An agent runs as a person.** It uses the access of whoever switched it
  on (or last saved it while on). If that person leaves or changes role,
  the agent stops being able to work and health alerts say so (ADR-183).
  Switch it on as someone who will stay and who can do its work.
- **Proposals first.** Agents report findings and propose; people approve
  or reject in Agents → Inbox, with a reason when rejecting (ADR-152).
  Rejecting the same thing twice as "not needed" or "already done" pauses
  it for 30 days (ADR-155).
- **Acting within limits is earned.** Replenishment, daily close (holding
  tills left open, ADR-201), invoice matching, allergen labels (making a
  new label for review, ADR-209), food safety, menu & margin, waste & expiry and supplier prices can be allowed to act by
  themselves, within amounts the customer sets, after a hold during which
  anyone who could decide can stop the action (ADR-145, ADR-186, ADR-187). Raise
  them from the Performance page when the record says READY (ADR-151); a
  kill switch on the Agents page pauses all actions.
- **Nothing is invented.** Targets, prices, tax rates and messages are the
  customer's to enter; an agent without them reports that it cannot judge.

## Before switching any agent on

- [ ] Agents → Setup check shows the agent Ready: every required check
      done, each missing one linked to the page that fixes it (ADR-243).
- [ ] The modules the pilot uses are on (Settings → Modules), including
      Agents.
- [ ] The person who will run each agent holds the access in the table
      below; check it on their own login.
- [ ] Usage limits set if the customer wants caps (Settings → Usage &
      limits): agent actions a month, AI tokens a month, MCP calls a day
      (ADR-146).
- [ ] For explanations and investigations: the assistant switched on with
      the customer's own key (Settings → Assistant, ADR-122). Agents work
      without it; they then do not explain their runs.
- [ ] The agents' week start chosen on the Agents page (Sunday for most of
      the GCC, ADR-173); the weekly summary follows it.

## The agents, what they need and the order to start them

For a new customer, switch on the **go-live readiness** agent first
(ADR-283): it needs no data and lists every set-up step still missing, each
linked to its upload template on Catalog → Import, until it reports set-up
complete. Then start with the agents that only read, then those that
propose, one or two at a time. For each: save its settings with it off, open **Preview with
the saved settings** (ADR-185) and adjust until the findings look right to
the customer, then switch it on.

| #   | Agent               | Runs as someone with                                          | Needs in the data                                                               | Customer enters                                                                                     |
| --- | ------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | Daily close         | POS view, sell or manage                                      | Registers, shifts and paid orders                                               | Cash tolerance, void and sales-drop percents                                                        |
| 2   | Food safety         | Food safety view                                              | HACCP records, equipment, lots with expiry dates                                | Compliance threshold, days before expiry                                                            |
| 3   | Invoice matching    | Invoices manage                                               | Purchase orders, receipts and draft supplier invoices                           | Minimum credit amount, days before uninvoiced receipts are reported                                 |
| 4   | Replenishment       | Purchasing manage (at the warehouses it covers)               | Reorder levels (or forecasts), supplier items with prices                       | Warehouses, basis; later the limits to act within                                                   |
| 5   | Menu & margin       | Recipe costs view                                             | Recipes with costs, selling prices, food cost targets                           | Target %; days before new prices start; whether to propose cheaper same-food swaps                  |
| 6   | Waste & expiry      | Stock valuation view                                          | Lots with expiry dates, consumption, write-offs                                 | Horizon and usage days, waste percent and minimum value                                             |
| 7   | Supplier prices     | Suppliers manage (whole organization) and catalog view        | Posted receipts; two or more approved suppliers per key product                 | Price rise %, switch saving %, price age                                                            |
| 8   | Labour vs sales     | Rosters manage, payroll view and POS view                     | Published rosters, clock-ins, salaries, POS sales                               | Labour cost target %, sales per labour hour range (nothing is checked until entered)                |
| 9   | Customer win-back   | Customers manage                                              | POS customers on orders, offer consent                                          | Lapsed and lost days, minimum orders, channel and the message (nothing proposed before)             |
| 10  | Delivery payouts    | Payments manage                                               | Imported delivery payout statements and delivery orders                         | Days of statements to check, minimum claim, agreed commission and fees (%), general or per platform |
| 11  | Allergen labels     | Nutrition view and recipes view (nutrition manage to approve) | Recipe labels, versions, allergen and nutrition declarations                    | Whether to report dishes with allergens not established                                             |
| 12  | Master data quality | Catalog manage                                                | Products, supplier items, units, allergen statements                            | Whether to report missing allergen statements and propose likely duplicates                         |
| 13  | People compliance   | HR view (training view for trainings)                         | Employees, documents with expiry dates, required trainings                      | Days ahead to report; whether to check trainings                                                    |
| 14  | Energy & utilities  | Expenses view and POS view                                    | Utility bills as expenses (Utilities group), POS sales; meter readings optional | Share of sales, rise and meter jump limits (%); utilities budgets are used when entered             |
| 15  | Usage variance      | Stock valuation view                                          | Sales by recipe, production, waste and posted counts                            | Days to look back, loss percent and minimum value                                                   |
| 16  | Go-live readiness   | Organization settings manage                                  | Nothing: it checks the set-up itself                                            | Whether employees, food-safety checkpoints and business customers are part of the set-up            |
| 17  | Supplier delivery   | Supplier view (organization) and purchasing view              | Purchase orders with expected dates, posted receipts                            | Days to look back, minimum deliveries, on-time, filled and rejected limits (%), overdue grace days  |
| 18  | Prep planning       | Production manage                                             | Preparations with an output product and active recipe; stock levels             | Forecast cover days, whether to plan for the forecast                                               |
| 19  | Sold out            | Menu manage, or POS manage at the branch; inventory view      | Tills with their warehouses, menu items with recipes or products, stock         | Sold out below (units), back on sale from (units)                                                   |

Notes per agent:

- **Daily close** checks the previous business day and catches up up to 7
  missed days (ADR-159). It never proposes; its value is the morning list.
- **Replenishment** in SUGGEST proposes order lines; in DRAFT it prepares
  draft purchase orders. Per-supplier amounts and per-warehouse caps
  (ADR-171, ADR-174) apply once it may act.
- **Menu & margin** proposes prices that meet the food cost target, and
  ingredient swaps to a cheaper product of the same library food with the
  same allergen statements (ADR-165). A swap becomes a draft recipe the
  chef checks and activates.
- **Waste & expiry** proposes transfers to a warehouse that uses the
  product; approving makes a draft shipment someone dispatches (ADR-177).
  Waste cooks record on the kitchen screen is written off the same day, so
  it counts in its next run (ADR-298).
- **Supplier prices** proposes making a cheaper approved supplier
  preferred; open orders are not changed (ADR-181). Where a price rose
  beyond the quote limit (default 15 %) and nothing cheaper is on file, it
  proposes asking the other approved suppliers to quote; approving makes a
  draft request for quotation (ADR-295).
- **Labour vs sales** proposes a roster review per branch and week; it
  changes no shift (ADR-178). When "Also propose next week's draft roster"
  is ticked, it proposes next week's shifts from a recent week, each day
  trimmed to what forecast sales need, with hours still short shown;
  approving adds them as drafts to adjust and publish (ADR-296).
- **Food safety** also reports checkpoints with fewer temperature readings
  yesterday than the readings expected per day (default 2), with a
  follow-up to enter the paper log by upload or photo (ADR-285).
- **Invoice matching** also follows up invoices read from a photo: lines
  left off, prices off the supplier's price list, and drafts left
  unposted (ADR-284).
- **Go-live readiness** progress and the next three steps are also on
  the agents overview, in the briefing and weekly summary, and over MCP
  (`get_go_live_status`) while it is on (ADR-288).
- **Supplier delivery** reports suppliers who deliver late, short or with
  rejects beyond the limits, and orders overdue, with one follow-up per
  supplier saying what to agree with them and how many days earlier to
  order; it changes no order (ADR-286). It also measures the days from
  approval to receipt and proposes setting the supplier's lead time when
  it is missing or off; approving updates the supplier, and reorder
  planning then orders that far ahead (ADR-291).
- **Prep planning** proposes one plan per kitchen each morning with the
  batches of each preparation; approving makes planned production orders
  for the day, which consume nothing until completed (ADR-287).
  The day's batches then show on that branch's kitchen screens, where
  cooks mark them made (ADR-297).
- **Sold out** works out during service how many of each menu item each
  branch's stock can still make, and proposes taking items off the till
  at that branch, and back on sale once there is enough again; items the
  branch doesn't offer are left alone. It can run several times a day
  (ADR-290). When a preparation ran short and its ingredients are in
  stock, it also proposes a batch (ADR-294). The till shows "N left" on
  items below its threshold (default 5), even while the agent is off
  (ADR-293).
- **Customer win-back** proposes a segment and a draft campaign with the
  customer's message; launching waits for a messaging provider (ADR-182,
  ADR-119).

## The first weeks

- [ ] Week 1: daily close and food safety on. The owner reads the runs each
      morning (Agents → Runs) and the overview (Agents → Overview).
- [ ] Week 2: invoice matching and replenishment (SUGGEST) on. Buyers
      decide in the inbox, always with a reason when rejecting.
      Several of one kind can be ticked and decided together, still with a
      reason; each is checked and carried out on its own (ADR-219).
      Managers with many proposals filter the inbox by agent, kind or
      branch (ADR-222), and save the filters they use daily as views (ADR-227).
      A proposal that one person should take on is handed to them ("Hand
      to"); reminders then go to them (ADR-224).
- [ ] Week 3 onwards: the others, one at a time, each after a preview.
- [ ] Branches that differ (a central kitchen, a small kiosk) get branch
      exceptions on the agent rather than looser settings for everyone
      (ADR-190).
- [ ] Each Monday (or the chosen week start): the weekly summary and the
      Weekly page with the customer; look at rejection reasons by month
      (Performance) to see what to tune, and at Activity (ADR-188) for what
      the agents did alone and who stopped what. With the assistant on,
      managers can also ask on Agents → Ask (ADR-189).
- [ ] Health alerts are addressed the same day: a failing agent, an agent
      whose person lost access, or one that did not run — for a branch at
      its own run hour, the alert names the branch (ADR-211).
- [ ] Agree how long proposals may wait before a reminder ("Remind after
      (hours)" on each agent, 24 by default; 0 for none). The deciders are
      reminded after that, settings managers after twice that (ADR-217).
      Where the manager isn't the right second line, name a backup on the
      agent (ADR-229).
- [ ] Set the hours agent notices go out (Agents page, e.g. 08:00 until
      22:00) so nobody is pinged overnight (ADR-225).
- [ ] Optionally close stale proposals ("Close after (days)", off by
      default): proposals left undecided that long are closed, and the
      agent proposes them afresh if still needed (ADR-218).
- [ ] A proposal that is right but can't be decided yet is snoozed for 1, 3
      or 7 days, or until a known day, rather than left waiting (ADR-221,
      ADR-231).
- [ ] After approval, follow what happened: each approved proposal shows its
      document now (order received, label approved, recipe activated…), and
      the person who approved it is reminded when it is stuck (ADR-245,
      ADR-249). People handed a proposal can decide it from the notification
      (ADR-247).
- [ ] With the master data quality agent on, work through the catalog gaps
      from the products list's Gap filter (categories in bulk) and the
      likely duplicates ("Keep this one, archive the others") (ADR-246,
      ADR-250, ADR-251).
- [ ] Each month, look at "What the agents found or saved" on Performance
      with the owner, by branch where it helps (ADR-252, ADR-258): money only
      where a proposal records an amount, the rest counted. Agree monthly
      targets for credits, payout claims and stock saved, and set them there
      (ADR-261); the weekly summary says how many are reached.
- [ ] Decide how long agent history is kept (Agents page, keep everything by
      default; 6 to 120 months) and who wants the weekly summary by email
      once an email provider is connected (ADR-255, ADR-257).
- [ ] When an agent starts behaving differently, look at Agents → Changes
      first: who changed which setting and when, field by field (ADR-264,
      ADR-265). Branch managers see their branch's estimated share of the
      monthly targets on Performance (ADR-263).

## Letting agents act

- [ ] On Agents → Performance, an agent's record reaches READY: at least 20
      decisions, 90 % or more approved, none rejected this month (ADR-150).
- [ ] Limits are set first: per-order and daily amounts (replenishment),
      credit amount (invoice matching), actions per run (food safety), price
      rise percent (menu & margin),
      transfer value (waste & expiry), acting saving percent (supplier
      prices), kitchens per run (prep planning), items per run (sold out),
      and the hold hours. The limit suggestions on the Performance page
      (ADR-176) show what people approved; use them only if the customer
      agrees.
- [ ] Raise the agent to "act within limits" from the Performance page.
      Review the actions it carried out in the inbox for the first weeks;
      lower it again at once if something is off.
      During the hold, scheduled actions can be stopped one by one or
      several together under "Scheduled by agents" (ADR-220); the kill
      switch stops every agent.

## Reading from photos

- [ ] On Agents → Performance, **Reading from photos** shows for posted
      invoices read from a photo how many lines people kept as read,
      corrected, removed or added, and headers corrected, by month and by
      supplier, with the tokens used; and for count sheets, the rows
      filled and left for a person (ADR-289). A supplier whose lines are
      often corrected is worth a better photo or a supplier item code.
- [ ] Corrections teach the reading: when an invoice read from a photo is
      posted, a line Claude could not match and a line the person added by
      hand with the same quantity are paired, and the supplier's code or
      wording is remembered on its item, so the next photo matches by
      itself (ADR-292).

## Billing (platform operator)

- [ ] The customer's plan is set on /platform; usage items include agent
      runs, actions, approvals, AI tokens, MCP calls and agent-days (a
      monthly fee per agent switched on, ADR-179).
- [ ] Seller details entered before the first statement is issued; tax as
      the operator decides; payments are recorded by hand (ADR-166 to
      ADR-169).

## Customers' own agents (MCP)

- [ ] An API key with `mcp:read` (and `mcp:decide` only if their agent may
      approve, change settings or suggest next steps), created by the
      person whose access it should use; or sign-in with OAuth (ADR-143,
      ADR-144).
- [ ] Their agent can read runs and proposals, decide, preview, change
      settings and limits, and suggest follow-ups — always as that person,
      audited with the MCP request id.
