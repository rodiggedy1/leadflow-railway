# Contractor payouts in LeadFlow — research notes

Researched: 2026-12-13. Status: **paused by the owner — no code written, nothing approved yet.**
Leaning: **Moov** (owner: "Moov might be best, Increase is too much").

Prices below come from public pages and search results on that date. They are list prices and
**must be confirmed in writing with the provider** before any decision.

---

## 1. What the owner wants

- Pay the cleaning teams from inside LeadFlow instead of by Zelle.
- Long-term dream: a contractor-payments solution **embedded in LeadFlow**, with LeadFlow becoming
  **its own product** that other cleaning companies use. Maids in Black is the first customer.

### Owner's answers so far
| Question | Answer |
|---|---|
| Employees or contractors? | Independent contractors (1099) |
| How are they paid today? | Zelle |
| How many teams? | About 20 |
| How often? | Weekly |
| Weekly total | About $20,000 (≈ 87 payments a month) |
| Instant pay? | Not for now ("no instant pay fee") — bank deposits only |
| Pay the team lead or each cleaner? | Not answered yet (assumed: one payment per team) |
| Which day is pay day? | Not answered yet |
| Who may approve pay runs? | Not answered yet (assumed: owner only) |
| Which bank does Maids in Black use? | Not answered yet |

---

## 2. What LeadFlow does today (code findings)

- Weekly team pay is already **calculated**, but **never sent**:
  - `server/payrollCalculator.ts` — one calculation: job revenue − 13 % operating cost, × team pay %,
    ± manual adjustments (rules effective from 2026-08-16).
  - `server/teamPayRouter.ts` and `server/leadflowJobsRouter.ts` (`getPayrollSummary`) — pay week starts Sunday (ET).
  - Payroll Summary page (`client/src/pages/PayrollSummaryExactLive.tsx`) — Summary CSV, team detail CSV, workbook download.
  - Cleaner app shows each team its pay for the day ("Today's total").
- No bank details, no payout provider, no record of who has been paid.
- Teams: `scheduling_teams`; per-team pay %: `cleaner_profiles.payPercent`; payroll groups by team name.
- Stripe is already used for customer card payments (`server/stripeClient.ts`, webhook at `/api/stripe/webhook`).
- LeadFlow is **built for one company**: of 140 tables only one has a company column, and "Maids in Black"
  is written into 84 server files. Turning LeadFlow into a product is its own large project.

---

## 3. Key rule: who may move money

- Paying **your own** contractors from **your own** money is just paying bills — fine.
- Moving money for **other companies** (the future product) needs state money-transmitter licences — unless a
  **licensed partner** moves the money and LeadFlow provides the software (how Gusto, Wingspan, Deel started).
- Wire transfers are the wrong tool for weekly pay ($15–30 each, manual). Use **ACH bank deposits**
  (cents each, 1–2 days) and later **instant payments** (RTP/FedNow).

---

## 4. Options compared (for ~20 teams × weekly ≈ 87 payments/month, ~$20k/week)

| Option | ≈ Monthly cost | Can become the product? | Notes |
|---|---|---|---|
| Zelle (today) | $0 | No | Manual, no records, no 1099s |
| Mercury bank API (own account) | $0–35 | No | Only if banking at Mercury; pays from *our* account only |
| **Moov** | **≈ $22–35** | **Yes** | List: 25¢ next-day ACH, 40¢ same-day, $15 per return. Built for platforms |
| Increase (bank API) | ≈ $43 | Yes | ≈ 50¢/ACH (undated page; contract pricing). Building blocks only |
| Stripe Connect | ≈ $280 | Yes | $2/active account/month + 0.25 % + $0.25 per payout. Easiest to build, but % fee |
| Dwolla | ≈ $250–435 | Yes | 0.5 % (max $5) pay-as-you-go or $250+/month plans (third-party figures) |
| Gusto | — | No | Contractor-only plan closed to new customers on 2026-10-01 |

Stripe maths: 0.25 % × $20,000 = $50/week + 20 × $0.25 = $5/week → ≈ $238/month + 20 × $2 = $40 → **≈ $280/month (≈ $3,300/year)**.
Moov maths: 87 × $0.25 ≈ $22 (next-day) or 87 × $0.40 ≈ $35 (same-day), plus any monthly/platform fee (unknown).

### Moov (preferred)
- Licensed money-movement platform for software companies; supports U.S. businesses.
- **Hosted onboarding link** (co-branded) for each contractor; the contractor enters bank and tax details on
  Moov's page, so **LeadFlow never stores bank numbers**. Each onboarded account gets its own Moov dashboard.
- KYC, sanctions screening, and (per Moov's payouts page) **IRS 1099 reporting and filing**.
- Payouts to linked bank accounts by ACH (next-day / same-day) or **instant (RTP)**, and instant by card.
- Docs note: sole proprietors may need to be set up as *business* accounts — confirm the right account type.
- Unknowns: monthly minimum / platform fee, 1099 price, Spanish/Portuguese onboarding, funding timing,
  sandbox access, approval time, structure for the multi-company future.

### Increase (considered, owner felt it is "too much")
- Bank-as-an-API, founded 2020 by Stripe's first employee; Gusto, Ramp, Tekion run on it; launched its own
  FDIC-insured Increase Bank in July 2026 (also Grasshopper Bank, First Internet Bank of Indiana).
- Cheapest engine at scale, real instant payments (RTP/FedNow), sandbox.
- But LeadFlow would have to build: secure bank-detail collection **and storage** (encrypted), account
  verification, 1099s (separate service), failed-payment handling. For the product: either each company opens
  its own Increase account and connects by OAuth (LeadFlow acts as their agent), or LeadFlow runs a "program"
  holding customer funds with BSA/AML compliance work and a lawyer's review.

### Stripe Connect (first recommendation, rejected on cost)
- Express accounts, Stripe-hosted onboarding, 1099s included, pays from the Stripe balance, ~2 business days.
- If used later: connected accounts cannot easily move to another platform account (teams would re-onboard).

---

## 5. Step 1 design sketch (to be rewritten for Moov once Moov answers)

Not approved. Needs owner approval for: **3 new database tables**, a **new payment integration**, and payments.

1. **Team sign-up** — Team Pay gets a "Bank deposit" column (Not set up / In review / Ready / Needs attention).
   Owner copies a team's Moov onboarding link and sends it themselves (no new automatic texts); the cleaner app
   gets a "Get paid by bank deposit" button. Teams not signed up stay on **Zelle** (fallback).
2. **Weekly pay run** (in Payroll Summary) — "Start pay run" freezes each team's amount from the existing
   calculation; flags unusually high amounts vs recent weeks; shows funds available vs needed (blocks if short);
   owner presses **Approve** (owner only); payments go out; Zelle teams get "Paid by Zelle" so every payment is
   recorded in one place.
3. **Never paid twice** — unique (company, week, team) in the database **and** an idempotency key at the provider.
   One team failing doesn't stop the others; failures can be retried safely.
4. **Cleaner app** — "Week of … · $X · Sent to your bank …, arriving …" or "Paid by Zelle".
5. **1099s** — via the provider (Moov says it files them); Zelle payments made before go-live are added separately by the accountant.
6. **Company-ready** — every new pay table carries a company id (only one company for now) so the product
   version needs no rebuild.

Proposed tables (names provisional): payout accounts (team ↔ provider account, status), pay runs
(company, week, status, approved by/at, totals), pay-run lines (team, frozen amount, method, status,
provider transfer id, idempotency key, failure reason, paid at).

Funding with Moov: weekly total pulled from the company bank account into Moov (ACH debit, ~1–2 days) or a
balance kept with Moov, then paid to each team's bank. Pay day may move ~1 day earlier than today.

**Testing:** offline unit tests (frozen cents, no double pay even with two simultaneous approvals, short-funds
block, partial failure + retry), local test database, then staging with the provider's **sandbox (fake money)**.
Sandbox keys go only into the **staging** environment settings, added by the owner; production untouched.

**Rollback:** code — Railway → Production → Deployments → redeploy previous. Database — only new tables,
harmless to leave; dropping them needs separate approval. Money already sent cannot be undone by a code
rollback (only by reversal with the provider, where possible) — hence the owner's Approve on every run.

---

## 6. Roadmap toward the product

1. Contractor pay for Maids in Black (Step 1 above).
2. Standout features: pay when the job is finished (after photos + sign-off), automatic lead/helper splits,
   tips passed through, earnings screen in the cleaner app, automatic quality bonuses, tax set-aside,
   Spanish/Portuguese. Rule needed for paying before the customer's card payment has settled (disputes).
3. Business groundwork (owner): LeadFlow as its own company, payments lawyer review of the money flow,
   provider platform approval, product name.
4. Make LeadFlow multi-company (large separation project).
5. Pilot with a friendly second cleaning company.
6. Later: wallet / debit card for contractors without a bank account.

---

## 7. Next steps when we come back

1. Owner sends the Moov email below; gets pricing, answers and **sandbox access**.
2. Owner answers the open questions in section 1 (lead vs each cleaner, pay day, approvers, bank).
3. Claude rewrites section 5 as a full Moov plan → owner approval → build on a `claude/*` branch → staging with fake money.

### Email to Moov (draft)

> **Subject:** Contractor payouts for a cleaning company (platform later)
>
> Hi Moov team,
>
> We run Maids in Black, a home-cleaning company, on our own operations software called LeadFlow. We'd like to
> use Moov to pay our independent contractors from inside LeadFlow:
>
> - About 20 contractor teams (1099), paid weekly by bank deposit
> - About $20,000 per week in total (about 90 payments per month)
> - Later: paying teams right after each finished job, including instant payments
>
> Longer term, LeadFlow will become software for other cleaning companies, and they would pay their own
> contractors through it.
>
> Could you tell us:
>
> 1. **Pricing:** next-day ACH, same-day ACH, instant (RTP/card) payouts, pulling funds from our bank (ACH debit), returns, and any monthly minimum or platform fee
> 2. **1099-NEC filing:** is it included, and what does it cost per form?
> 3. **Sign-up:** can our contractors sign up through your hosted onboarding link? Is it available in Spanish and Portuguese?
> 4. **Funding:** how do we fund payouts (pull from our bank, or keep a balance with Moov), and how long does each step take?
> 5. **Account setup:** what's the right setup for us now, and later when other cleaning companies use LeadFlow to pay their contractors?
> 6. **Sandbox:** can we get test access so we can build and test before going live?
> 7. **Approval:** what do you need from us, and how long does it usually take?
>
> Thanks,
> [Your name]
> Maids in Black · [phone]

---

## Sources (as of 2026-12-13)

- Moov: [pricing](https://moov.io/pricing) · [fee plans](https://docs.moov.io/guides/billing/plan-options/) ·
  [hosted onboarding](https://docs.moov.io/guides/accounts/hosted-onboarding/) ·
  [onboarding links](https://docs.moov.io/guides/dashboard/accounts/onboarding-links) ·
  [account types](https://docs.moov.io/guides/accounts/account-types/) ·
  [payouts](https://deploy-preview-103--moov-io.netlify.app/payouts) · [features](https://www.Moov.io/features)
- Increase: [home](https://increase.com) · [fees](https://increase.com/fees) ·
  [compliance overview](https://increase.com/documentation/compliance-overview) ·
  [programs](https://increase.com/documentation/programs) · [onboarding](https://increase.com/documentation/onboarding) ·
  [Increase Bank announcement](https://increase.com/articles/announcing-increase-bank) ·
  [FinTech Global](https://fintech.global/2026/07/31/increase-launches-fdic-member-bank-for-fintech-builders/) ·
  [APIs.io pricing profile](https://apis.io/plans/increase-com/increase-com-plans-pricing/)
- Stripe: [Connect pricing](https://stripe.com/en-us/connect/pricing) · [Instant Payouts for Connect](https://docs.stripe.com/connect/instant-payouts)
- Mercury: [pricing](https://mercury.com/pricing) · [release notes](https://mercury.com/releases?category=Payments)
- Gusto: [plans update (contractor-only plan closed)](https://support.gusto.com/article/178940181843255/whats-new-with-gusto-plans-starting-october) ·
  [Embedded: paying contractors](https://docs.gusto.com/embedded-payroll/docs/paying-contractors)
- Dwolla: [NerdWallet review](https://www.nerdwallet.com/business/software/learn/dwolla)
- General: [Plaid — payment processing costs](https://plaid.com/en-eu/resources/payments/payment-processing-costs/) ·
  [FedNow vs RTP](https://paymentrailsreview.com/read/fednow-vs-rtp-real-time-payments/) ·
  [Wise — contractor payroll software 2026](https://wise.com/us/blog/batchtransfer-contractor-payroll-software) ·
  [ADP — embedded payroll partners](https://www.adp.com/resources/articles-and-insights/articles/c/choosing-the-right-embedded-payroll-partner)
