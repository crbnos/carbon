// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Kysely } from "kysely";
import { type AdvisoryLock, withAdvisoryLock } from "./advisory-lock.ts";
import type { KyselyDatabase } from "./client.ts";
import type { Database } from "./types.ts";

export type SalesInvoiceSendLock<T> = AdvisoryLock<T>;

/** How long a job waits for another sender before its step fails and is
 *  retried: longer than a send takes, shorter than a step may run. */
const SEND_LOCK_WAIT = "30s";

/** How long a send may hold the lock (`holdLimit` of `withAdvisoryLock`). A
 *  send (a few Supabase calls of at most 25 s, the PDF, SMTP or Stripe) takes
 *  well under 2 minutes, and a send still running past this limit can be sent
 *  a second time. It stays under Vercel's default function limit of 5
 *  minutes, so the retry of a step cut off there finds the lock free; on a
 *  host with no limit it is the only bound. */
export const SEND_LOCK_HOLD_LIMIT = "4min";

export type SendLockOptions = {
  /** A Postgres interval; SEND_LOCK_HOLD_LIMIT when not given. */
  holdLimit?: string;
};

type Invoice = { companyId: string; invoiceId: string };

const sendLockKey = ({ companyId, invoiceId }: Invoice) =>
  `salesInvoiceSend:${companyId}:${invoiceId}`;

/**
 * Runs `send` while this caller holds the invoice's send lock, or returns
 * `{ locked: false }` without running it when another caller holds it.
 *
 * The daily recurring-billing job, invoice-automate and a person's Send or
 * Post share no other lock, so each can read an unsent invoice and send it:
 * the customer got the invoice twice. Under the lock, `send` must read
 * `sentAt` again (another sender can finish between a caller's first read
 * and the lock) and skip a sent invoice. A sender that queues a send stamps
 * `sendQueuedAt` before the job takes the lock, so the invoice reads
 * "Sending…"; the job clears it when the send ends, sent or not. `sentAt`
 * means the invoice was sent, and a sender that dies or hangs leaves it
 * unsent, for a retry or a Send.
 */
export async function withSalesInvoiceSendLock<T>(
  db: Kysely<KyselyDatabase>,
  invoice: Invoice,
  send: () => Promise<T>,
  options?: SendLockOptions
): Promise<SalesInvoiceSendLock<T>> {
  return withAdvisoryLock(db, sendLockKey(invoice), send, {
    holdLimit: options?.holdLimit ?? SEND_LOCK_HOLD_LIMIT
  });
}

/**
 * `withSalesInvoiceSendLock` for a job: waits for another sender to finish
 * instead of returning at once. The job then reads `sentAt` under the lock and
 * skips an invoice the other sender sent, or sends one it did not (it failed,
 * or its worker died). Returning "not sent" at once instead left the job's
 * step done with nothing sent, and nothing sent the invoice after a failed
 * holder. A wait longer than SEND_LOCK_WAIT throws (lock_timeout), so the step
 * fails and Inngest retries it.
 */
export async function waitForSalesInvoiceSendLock<T>(
  db: Kysely<KyselyDatabase>,
  invoice: Invoice,
  send: () => Promise<T>,
  options?: SendLockOptions
): Promise<T> {
  const sent = await withAdvisoryLock(db, sendLockKey(invoice), send, {
    wait: SEND_LOCK_WAIT,
    holdLimit: options?.holdLimit ?? SEND_LOCK_HOLD_LIMIT
  });
  if (!sent.locked) throw new Error("The send lock was not taken");
  return sent.result;
}

// The only writers of an invoice's send state (`sendQueuedAt`, `sentAt`,
// `sentTo`, `sendError`, `sendVia`), so each guard is written once. They
// write through the Supabase client, not `db`: a sender holds the send lock on
// one of `db`'s connections, and a second one per sender could drain the pool.

type Client = SupabaseClient<Database>;

export type SalesInvoiceSendVia = "Email" | "Stripe";

/** A failed send's reason when its error had none: an empty one reads as no error. */
export const SALES_INVOICE_SEND_FAILED = "The invoice did not go out";

const salesInvoiceRow = (client: Client, invoice: Invoice) => ({
  update: (values: Database["public"]["Tables"]["salesInvoice"]["Update"]) =>
    client
      .from("salesInvoice")
      .update(values)
      .eq("id", invoice.invoiceId)
      .eq("companyId", invoice.companyId)
});

/**
 * Starts a person's send: the invoice reads "Sending…" until the job ends this
 * queue (`queuedAt`). `queued` is false when the invoice was sent meanwhile.
 */
export async function queueSalesInvoiceSend(
  client: Client,
  invoice: Invoice,
  args: { queuedAt: string; sendVia?: SalesInvoiceSendVia }
): Promise<{ queued: boolean; error: PostgrestError | null }> {
  const queued = await salesInvoiceRow(client, invoice)
    .update({
      sendQueuedAt: args.queuedAt,
      sendError: null,
      ...(args.sendVia ? { sendVia: args.sendVia } : {})
    })
    .is("sentAt", null)
    .select("id");
  return { queued: (queued.data?.length ?? 0) > 0, error: queued.error };
}

/** Records a send the customer got, and ends any queue. */
export async function markSalesInvoiceSent(
  client: Client,
  invoice: Invoice,
  args: { sentAt: string; sentTo: string; sendVia: SalesInvoiceSendVia }
): Promise<PostgrestError | null> {
  const { error } = await salesInvoiceRow(client, invoice).update({
    sentAt: args.sentAt,
    sentTo: args.sentTo,
    sendVia: args.sendVia,
    sendError: null,
    sendQueuedAt: null
  });
  return error;
}

/**
 * Records a failed send of an unsent invoice, never with an empty reason, and
 * ends its queue. With `queuedAt`, only while that queue is still the
 * invoice's; without it (an automatic send), only while no Send is queued: a
 * person's Send owns the invoice's state until it ends.
 */
export async function markSalesInvoiceSendFailed(
  client: Client,
  invoice: Invoice,
  args: { sendError: string; queuedAt?: string; sendVia?: SalesInvoiceSendVia }
): Promise<PostgrestError | null> {
  const update = salesInvoiceRow(client, invoice)
    .update({
      sendError: args.sendError.trim() || SALES_INVOICE_SEND_FAILED,
      sendQueuedAt: null,
      ...(args.sendVia ? { sendVia: args.sendVia } : {})
    })
    .is("sentAt", null);
  const { error } = await (args.queuedAt
    ? update.eq("sendQueuedAt", args.queuedAt)
    : update.is("sendQueuedAt", null));
  return error;
}

/** Ends a person's queued send that its run left open; a newer queue stays. */
export async function endSalesInvoiceSendQueue(
  client: Client,
  invoice: Invoice,
  queuedAt: string
): Promise<PostgrestError | null> {
  const { error } = await salesInvoiceRow(client, invoice)
    .update({ sendQueuedAt: null })
    .eq("sendQueuedAt", queuedAt);
  return error;
}
