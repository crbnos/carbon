# @carbon/ee/stripe-connect

Stripe Connect: a paid Stripe invoice becomes a Carbon payment, settled against
its sales invoice and posted to the ledger. A refund or a void reverses it.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This folder has no tests of its own. Two neighbours test what it writes:

- The fee and the void of a recorded payment:
  `e2e/database/invoicing/post-payment/processor-fee.test.ts`.
- The sweep's cursor:
  `packages/jobs/src/inngest/functions/integrations/stripe-connect-pull-sweep.test.ts`.

Write a title as the rule ("a second delivery of the same amount records
nothing"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A second delivery of the same paid amount records nothing
  (`recordStripeConnectPayment`).
- A delivery with a higher paid amount records one more payment for the
  difference, with the fee in proportion.
- A payment left in Draft by a crashed delivery is finished at its own amount.
- A missing bank account, fee account or sequence throws, so Stripe retries.
- `voidStripeConnectPayment` reverses every payment of the invoice that is not
  Voided.
- `stripeConnectHealthcheck` is false until charges and payouts are both
  enabled.

## Where to start reading

- Recording a payment: `recordStripeConnectPayment` in
  `packages/ee/src/stripe-connect/payment.server.ts`.
- Reversing one: `voidStripeConnectPayment`.
- The webhook that calls both: `apps/erp/app/routes/api+/webhook.stripe-connect.ts`.
- The sweep for missed webhooks:
  `packages/jobs/src/inngest/functions/integrations/stripe-connect-pull-sweep.ts`.

## Domain terms

- **Paid amount** — `amount_paid` on a Stripe invoice. It is cumulative, so
  one Stripe invoice can map to several Carbon payments.
- **Mapping** — an `externalIntegrationMapping` row from the Stripe invoice id
  to a payment. Read all of them with `getAllByExternalId`; the singular
  `getByExternalId` sees one.
- **Full reversal only** — a void mirrors every journal line, the fee too. A
  partial refund is logged and left for a person.
- **Healthy** — charges and payouts enabled. `companyIntegration.active` is
  true as soon as the account exists, before onboarding ends, so it does not
  mean healthy. `getStripeConnectAccountId` checks `chargesEnabled` as well.
- **Realized rate** — the exchange rate of the Stripe payout
  (`getConnectInvoicePaymentDetails`). It goes on the payment; the invoice
  keeps its booked rate, and the difference is the FX gain or loss.

## Never

- Write a Stripe payment into Carbon by any path but
  `recordStripeConnectPayment`. Do not read first to guard it; it reconciles
  against the mappings itself.
- Delete a `payment` row outside that function. Its settlements would be left
  behind.
- Advance the sweep's cursor on the paid time. The Stripe query filters on
  `created`, so the cursor moves on `created`.
- Report a sent invoice as failed because a later step failed. The caller
  would retry and send a second Stripe invoice.
- Import `@carbon/stripe/connect.server` from `config.tsx`. It is bundled for
  the browser.

## How it connects

- **@carbon/stripe** — the Stripe calls (`getConnectAccountStatus`,
  `getConnectInvoicePaymentDetails`, `fromStripeAmount`). See
  `packages/stripe/AGENTS.md`.
- **invoicing** — the journal is built by the `post-payment` posting; the fee
  is its `fee` field and a reversal is its `void` operation.
- **accounting** — the bank, receivable and fee accounts come from
  `accountDefault` when the payment is recorded.
- **@carbon/ee** — `StripeConnect` is exported from the root barrel, and the
  hooks are registered in `packages/ee/src/hooks.server.ts`.
  `stripeConnectOnInstall` and `stripeConnectOnUninstall` do nothing.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Plan and edition gating: `packages/stripe/docs/billing-system.md`
- The mapping service: `packages/ee/AGENTS.md`
