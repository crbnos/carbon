// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./types.ts";

/** The ways a person's send reaches the customer: `salesInvoice.sendVia`. */
export const SALES_INVOICE_SEND_VIAS = ["Email", "Stripe"] as const;

export type SalesInvoiceSendVia = (typeof SALES_INVOICE_SEND_VIAS)[number];

/** A sales invoice as a send-tracked document (`./document-send`). */
export const salesInvoiceDocument = (invoice: {
  companyId: string;
  invoiceId: string;
}) => ({
  table: "salesInvoice" as const,
  companyId: invoice.companyId,
  id: invoice.invoiceId
});

/** A person's email send that failed on every retry, or never started. */
export const SALES_INVOICE_EMAIL_FAILED = "Failed to send email";

/** A person's Stripe send that failed on every retry, or never started. */
export const SALES_INVOICE_STRIPE_SEND_FAILED = "Failed to send invoice";

/**
 * The contract an invoice was drafted from, or null.
 *
 * @throws When the read fails.
 */
export async function getInvoiceContractId(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceId: string
): Promise<string | null> {
  const invoice = await client
    .from("salesInvoice")
    .select("customerContractId")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (invoice.error) throw new Error(invoice.error.message);
  return invoice.data?.customerContractId ?? null;
}

/**
 * The rental agreement an invoice bills, or null.
 *
 * @throws When the read fails.
 */
export async function getInvoiceRentalAgreementId(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceId: string
): Promise<string | null> {
  const line = await client
    .from("salesInvoiceLine")
    .select("rentalAgreementId")
    .eq("invoiceId", invoiceId)
    .eq("companyId", companyId)
    .not("rentalAgreementId", "is", null)
    .limit(1)
    .maybeSingle();
  if (line.error) throw new Error(line.error.message);
  return line.data?.rentalAgreementId ?? null;
}

/**
 * The automation mode for an invoice: its recurring source's effective mode —
 * the contract's when it was drafted from one, else its rental agreement's.
 * Null when the invoice has no recurring source (nothing to automate). The
 * invoice job and the invoice Send action both read it, so they agree on
 * whether a send goes through Stripe or email.
 *
 * @throws When a read fails.
 */
export async function resolveInvoiceAutomation(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceId: string
): Promise<Database["public"]["Enums"]["invoiceAutomation"] | null> {
  // Both at once: the invoice page asks on every load of a sendable invoice.
  const [customerContractId, rentalAgreementId] = await Promise.all([
    getInvoiceContractId(client, companyId, invoiceId),
    getInvoiceRentalAgreementId(client, companyId, invoiceId)
  ]);
  if (customerContractId) {
    const contract = await client
      .from("customerContracts")
      .select("effectiveInvoiceAutomation")
      .eq("id", customerContractId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (contract.error) throw new Error(contract.error.message);
    return contract.data?.effectiveInvoiceAutomation ?? null;
  }

  if (!rentalAgreementId) return null;

  const agreement = await client
    .from("rentalAgreements")
    .select("effectiveInvoiceAutomation")
    .eq("id", rentalAgreementId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (agreement.error) throw new Error(agreement.error.message);
  return agreement.data?.effectiveInvoiceAutomation ?? null;
}

/**
 * Whether a person's Send of this posted invoice goes through Stripe: the way
 * its last send went, or, never sent, the way its contract or rental agreement
 * sends. An invoice someone emailed is emailed again, so a failed email is not
 * retried through Stripe.
 *
 * @throws When a read fails.
 */
export async function salesInvoiceSendsViaStripe(
  client: SupabaseClient<Database>,
  companyId: string,
  invoice: { id: string; sendVia: string | null }
): Promise<boolean> {
  if (invoice.sendVia) return invoice.sendVia === "Stripe";
  return (
    (await resolveInvoiceAutomation(client, companyId, invoice.id)) ===
    "Post and Send via Stripe"
  );
}
