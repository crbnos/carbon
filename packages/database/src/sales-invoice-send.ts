// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { SupabaseClient } from "@supabase/supabase-js";
import { type Kysely, sql } from "kysely";
import { type AdvisoryLock, withAdvisoryLock } from "./advisory-lock.ts";
import type { KyselyDatabase } from "./client.ts";
import type { SalesInvoiceSendVia } from "./invoice-automation.ts";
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
 * and the lock) and skip a sent invoice. A person's Send stamps
 * `sendQueuedAt` before its job takes the lock ("Sending…"), and the job
 * clears it when the send ends. `sentAt` means the invoice was sent, and a
 * sender that dies or hangs leaves it unsent, for a retry or a Send.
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
// `sentTo`, `sendError`, `sendVia`). Those that run under the send lock write
// through the Supabase client: the lock holds one of `db`'s connections, and
// a second per sender could drain the pool.

type Client = SupabaseClient<Database>;

const update = (
  client: Client,
  { companyId, invoiceId }: Invoice,
  values: Database["public"]["Tables"]["salesInvoice"]["Update"]
) =>
  client
    .from("salesInvoice")
    .update(values)
    .eq("id", invoiceId)
    .eq("companyId", companyId);

/**
 * Claims a person's send: the invoice reads "Sending…" until the job ends
 * this queue. In one write, so two callers cannot both claim it. Refused
 * (`claimed: false`) when the invoice was sent, or a send may still be
 * running (`sales_invoice_send_in_flight`).
 */
export async function queueSalesInvoiceSend(
  db: Kysely<KyselyDatabase>,
  invoice: Invoice,
  args: { queuedAt: string; sendVia: SalesInvoiceSendVia }
): Promise<{ claimed: true } | { claimed: false; reason: "sent" | "sending" }> {
  const claimed = await db
    .updateTable("salesInvoice")
    .set({
      sendQueuedAt: args.queuedAt,
      sendVia: args.sendVia,
      sendError: null
    })
    .where("id", "=", invoice.invoiceId)
    .where("companyId", "=", invoice.companyId)
    .where("sentAt", "is", null)
    .where(sql<boolean>`NOT sales_invoice_send_in_flight("sendQueuedAt")`)
    .executeTakeFirst();
  if (claimed.numUpdatedRows) return { claimed: true };
  const current = await db
    .selectFrom("salesInvoice")
    .select("sentAt")
    .where("id", "=", invoice.invoiceId)
    .where("companyId", "=", invoice.companyId)
    .executeTakeFirst();
  return { claimed: false, reason: current?.sentAt ? "sent" : "sending" };
}

/** Records a send the customer got, and ends any queue. */
export function stampSalesInvoiceSent(
  client: Client,
  invoice: Invoice,
  args: { sentAt: string; sentTo: string; sendVia: SalesInvoiceSendVia }
) {
  return update(client, invoice, {
    ...args,
    sendError: null,
    sendQueuedAt: null
  });
}

/** Whose send a failure ends: a person's queued Send, or one no queue owns
 *  (the daily run, or what a Post itself sends). */
export type SalesInvoiceSendOwner = { queuedAt: string } | "automatic";

/** The reason a failed send records: never empty, which would read as no error. */
export const sendFailureReason = (sendError: string) =>
  sendError.trim() || "The invoice did not go out";

/**
 * Records a failed send of an unsent invoice, never with an empty reason, and
 * ends its queue. A person's Send owns the invoice's state until it ends: its
 * failure writes only while its queue is still the invoice's, and an
 * automatic send's only while no Send is queued.
 */
export function stampSalesInvoiceSendFailed(
  client: Client,
  invoice: Invoice,
  args: {
    sendError: string;
    owner: SalesInvoiceSendOwner;
    sendVia?: SalesInvoiceSendVia;
  }
) {
  const failed = update(client, invoice, {
    sendError: sendFailureReason(args.sendError),
    sendQueuedAt: null,
    ...(args.sendVia ? { sendVia: args.sendVia } : {})
  }).is("sentAt", null);
  return args.owner === "automatic"
    ? failed.is("sendQueuedAt", null)
    : failed.eq("sendQueuedAt", args.owner.queuedAt);
}

/** Ends a person's queued send that sent nothing (a zero invoice); a newer
 *  queue stays. */
export function endSalesInvoiceSendQueue(
  client: Client,
  invoice: Invoice,
  queuedAt: string
) {
  return update(client, invoice, { sendQueuedAt: null }).eq(
    "sendQueuedAt",
    queuedAt
  );
}
