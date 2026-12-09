# @carbon/ee/stripe-connect

## Rules no test proves yet

- A second delivery of the same paid amount records nothing (`recordStripeConnectPayment`).
- A delivery with a higher paid amount records one more payment for the difference, with the fee in proportion.
- A payment left in Draft by a crashed delivery is finished at its own amount.
- A missing bank account, fee account or sequence throws, so Stripe retries.
- `voidStripeConnectPayment` reverses every payment of the invoice that is not Voided.
- `stripeConnectHealthcheck` is false until charges and payouts are both enabled.

## Domain terms

- Paid amount — `amount_paid` on a Stripe invoice. It is cumulative, so one Stripe invoice can map to several Carbon payments.
- Mapping — an `externalIntegrationMapping` row from the Stripe invoice id to a payment. Read all of them with `getAllByExternalId`; the singular `getByExternalId` sees one.
- Full reversal only — a void mirrors every journal line, the fee too. A partial refund is logged and left for a person.
- Healthy — charges and payouts enabled. `companyIntegration.active` is true as soon as the account exists, before onboarding ends, so it does not mean healthy. `getStripeConnectAccountId` checks `chargesEnabled` as well.
- Realized rate — the exchange rate of the Stripe payout (`getConnectInvoicePaymentDetails`). It goes on the payment; the invoice keeps its booked rate, and the difference is the FX gain or loss.

## Never

- Write a Stripe payment into Carbon by any path but `recordStripeConnectPayment`. Do not read first to guard it; it reconciles against the mappings itself.
- Delete a `payment` row outside that function. Its settlements would be left behind.
- Advance the sweep's cursor on the paid time. The Stripe query filters on `created`, so the cursor moves on `created`.
- Report a sent invoice as failed because a later step failed. The caller would retry and send a second Stripe invoice.
