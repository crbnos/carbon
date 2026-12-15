// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Why a posted invoice was not emailed: the company has no Email delivery.
 * The invoice page matches it to offer "Set up Email", so the job and the page
 * read the same text.
 */
export const INVOICE_SEND_NOT_CONFIGURED =
  "Not emailed: Email isn't set up for this company. Set it up in Settings → Integrations, then press Send.";

/**
 * Whether an invoice was not emailed because the company has no Email
 * delivery: today's text, or the one invoices were stamped with before it.
 */
export const isInvoiceSendNotConfigured = (sendError: string | null) =>
  sendError === INVOICE_SEND_NOT_CONFIGURED ||
  sendError === "Email sending is not configured";

/** Why a sandbox company's invoice is not sent through Stripe. */
export const STRIPE_SEND_SANDBOX_BLOCKED =
  "Sandbox: Stripe sends are blocked, because Stripe emails the customer";
