# @carbon/stripe

## The rules are the test titles

Write a title as the rule ("sends the net unit price unrounded"), never as the mechanism. A new pure rule goes in `src/connect-invoice.ts`, which has no client and no env, so it can be tested.

## Rules no test proves yet

- All of platform billing: `processStripeEvent`, `syncStripeDataToKV` and `updateSubscriptionQuantityForCompany` have no test.
- A draft whose Stripe total differs from `expectedConnectInvoiceTotal` is deleted, not sent (`createAndSendConnectInvoice`).
- Every Stripe write of a send carries an idempotency key derived from `idempotencyKey`, so a retry replays the invoice.
- `toStripeAmount` and `fromStripeAmount` on zero- and three-decimal currencies.
- `retrieveConnectCustomer` answers null for a missing or deleted customer.
- A Connect event verified with the platform secret fails (`constructConnectWebhookEvent`).

## Domain terms

- Platform and Connect — two Stripe clients, two API versions, two webhook endpoints, two secrets. `stripe` bills the company for Carbon; `stripeConnect` and every call with `stripeAccount` act on the company's own account.
- `companyPlan` — the durable mirror of the subscription. Its `id` is the company id. Redis holds the same state by Stripe customer id.
- Partner plans — stored as `PARTNER-300` and the like. Compare a plan only after `normalizePlanId` (`@carbon/utils`).
- `taxPercent` — a fraction between 0 and 1 in Carbon; Stripe's `percentage` is out of 100.
- Invoice currency — the Stripe invoice is built from the line's `converted*` columns. The unprefixed ones are base currency.
- `setupPrice` is in neither the subtotal nor the tax base of the `salesInvoices` view, so it is not billed.
- Line discount — sent as the net unit price of the merchandise item. Add-ons and shipping go at full price. Stripe coupons are not used: a coupon discounts the whole invoice.
- Send dates — whole company calendar days, left unset when Stripe would refuse them, never "now": a retry must send the same parameters, or Stripe refuses the reused key.
- Best-effort after the send — storing the PDF and writing the payment link may fail without failing the send. A retry would create a second Stripe invoice.

## Never

- Write the subscription state of `companyPlan` outside `syncStripeDataToKV`.
- Call a function here for a user without `requireCompanyOwner` (`@carbon/auth/company.server`) first. These functions do not check the caller.
- Handle a webhook without verifying its signature with that endpoint's own secret.
- Multiply by 100 by hand. Use `toStripeAmount`.
- Search customers with `customers.search`: it lags indexing and duplicates a customer created a moment ago.

Ask before adding a webhook event, changing the plan catalog or price ids, or the bypass lists.

## How it connects

- invoicing — reading Carbon's customer tax settings into Stripe's `none`, `exempt` or `reverse` is the ERP's job, not this package's.

## Feature guides

- `packages/stripe/docs/billing-system.md`: Billing System
