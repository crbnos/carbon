# @carbon/stripe

Stripe for Carbon Cloud: the company's own subscription (checkout, webhooks,
the plan mirror) and Stripe Connect (a company sends its sales invoices
through its own Stripe account).

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This package has no tests of its own. Its rules are tested by its callers:

```bash
# The line mapping and the dates of a Stripe invoice
cd packages/jobs && pnpm exec vitest list src/invoicing/stripe-invoice-lines
# Invoice automation, with Stripe's API replaced by a recorder
cd e2e && pnpm exec vitest list database/invoicing/automate-invoice
```

Write a title as the rule ("sends the net unit price unrounded"), never as the
mechanism. A new pure rule goes in `src/connect-invoice.ts`, which has no
client and no env, so it can be tested.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- All of platform billing: `processStripeEvent`, `syncStripeDataToKV` and
  `updateSubscriptionQuantityForCompany` have no test.
- A draft whose Stripe total differs from `expectedConnectInvoiceTotal` is
  deleted, not sent (`createAndSendConnectInvoice`).
- Every Stripe write of a send carries an idempotency key derived from
  `idempotencyKey`, so a retry replays the invoice.
- `toStripeAmount` and `fromStripeAmount` on zero- and three-decimal
  currencies.
- `retrieveConnectCustomer` answers null for a missing or deleted customer.
- A Connect event verified with the platform secret fails
  (`constructConnectWebhookEvent`).

## Where to start reading

- A Stripe event for Carbon's own billing: `processStripeEvent`, then
  `syncStripeDataToKV` (`src/stripe.server.ts`).
- Sending a posted sales invoice: `sendPostedSalesInvoiceViaStripe`
  (`src/send-sales-invoice.server.ts`).
- What a Carbon invoice is worth to Stripe: the header of
  `src/connect-invoice.ts`, then `toStripeInvoiceLines`.
- The Stripe calls of a send: `createAndSendConnectInvoice`
  (`src/connect.server.ts`).
- Connect customers: `upsertConnectCustomer`, `findConnectCustomersByEmail`.

## Domain terms

- **Platform and Connect** — two Stripe clients, two API versions, two webhook
  endpoints, two secrets. `stripe` bills the company for Carbon;
  `stripeConnect` and every call with `stripeAccount` act on the company's own
  account.
- **`stripe` is null** when `STRIPE_SECRET_KEY` is unset, which is every
  edition but Cloud. Every function handles it.
- **`companyPlan`** — the durable mirror of the subscription. Its `id` is the
  company id. Redis holds the same state by Stripe customer id.
- **Partner plans** — stored as `PARTNER-300` and the like. Compare a plan
  only after `normalizePlanId` (`@carbon/utils`).
- **`taxPercent`** — a fraction between 0 and 1 in Carbon; Stripe's
  `percentage` is out of 100.
- **Invoice currency** — the Stripe invoice is built from the line's
  `converted*` columns. The unprefixed ones are base currency.
- **`setupPrice`** is in neither the subtotal nor the tax base of the
  `salesInvoices` view, so it is not billed.
- **Line discount** — sent as the net unit price of the merchandise item.
  Add-ons and shipping go at full price. Stripe coupons are not used: a coupon
  discounts the whole invoice.
- **Send dates** — whole company calendar days, left unset when Stripe would
  refuse them, never "now": a retry must send the same parameters, or Stripe
  refuses the reused key.
- **Best-effort after the send** — storing the PDF and writing the payment
  link may fail without failing the send. A retry would create a second Stripe
  invoice.

## Never

- Write the subscription state of `companyPlan` outside `syncStripeDataToKV`.
- Call a function here for a user without `requireCompanyOwner`
  (`@carbon/auth/company.server`) first. These functions do not check the
  caller.
- Handle a webhook without verifying its signature with that endpoint's own
  secret.
- Multiply by 100 by hand. Use `toStripeAmount`.
- Search customers with `customers.search`: it lags indexing and duplicates a
  customer created a moment ago.

Ask before adding a webhook event, changing the plan catalog or price ids, or
the bypass lists.

## How it connects

- **erp** — the routes `api+/webhook.stripe.ts` and
  `api+/webhook.stripe-connect.ts`, billing settings, and `postSalesInvoice`.
- **@carbon/jobs** — invoice automation calls the same send
  (`sendPostedInvoiceViaStripe`).
- **@carbon/ee** — records a Connect payment as a Carbon payment and gates
  features by plan. It imports this package; this package never imports it,
  which is why the send takes `linkStripeInvoice` as an argument.
- **invoicing** — reading Carbon's customer tax settings into Stripe's
  `none`, `exempt` or `reverse` is the ERP's job, not this package's.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/stripe
```

## Design records

- Billing architecture and who may manage billing:
  `packages/stripe/docs/billing-system.md`
- The Connect payment recorder: `packages/ee/src/stripe-connect/AGENTS.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `packages/stripe/docs/billing-system.md`: Billing System
