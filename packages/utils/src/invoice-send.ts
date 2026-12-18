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

/** The addresses trimmed, without blanks, repeats or any in `exclude`,
 *  whatever their case. */
function uniqueEmails(emails: string[], exclude: string[]): string[] {
  const seen = new Set(exclude.map((email) => email.toLowerCase()));
  return emails
    .map((email) => email.trim())
    .filter((email) => {
      const key = email.toLowerCase();
      if (!email || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** BCC: the person's chosen BCC (none chosen: the company's default BCC),
 *  and the sender's own copy, as a person's send always gave them; neither
 *  repeats a To or CC address. Only the chosen BCC is a recipient to record. */
export function invoiceEmailBcc(args: {
  to: string;
  cc: string[];
  chosen?: string[] | null;
  senderEmail?: string | null;
}): { chosen: string[]; senderCopy: string | null } {
  const chosen = uniqueEmails(args.chosen ?? [], [args.to, ...args.cc]);
  const [senderCopy = null] = args.senderEmail
    ? uniqueEmails([args.senderEmail], [args.to, ...args.cc, ...chosen])
    : [];
  return { chosen, senderCopy };
}

/** CC: the person's chosen CC alone when set; else the customer's default
 *  CC, else the company's, plus the receivables mailbox — de-duplicated,
 *  never repeating the recipient. The send job sends it, and the Send and
 *  Post dialogs start with it. */
export function invoiceEmailCc(args: {
  /** The recipient, never repeated; absent when the dialog has not picked one. */
  to?: string;
  customerDefaultCc: string[] | null;
  companyDefaultCc: string[] | null;
  receivablesEmail: string | null;
  chosen?: string[] | null;
}): string[] {
  const base =
    args.customerDefaultCc && args.customerDefaultCc.length > 0
      ? args.customerDefaultCc
      : (args.companyDefaultCc ?? []);
  return uniqueEmails(
    args.chosen ?? [
      ...base,
      ...(args.receivablesEmail ? [args.receivablesEmail] : [])
    ],
    args.to ? [args.to] : []
  );
}
