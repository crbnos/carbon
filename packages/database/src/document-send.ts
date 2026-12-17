// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Kysely } from "kysely";
import { type AdvisoryLock, withAdvisoryLock } from "./advisory-lock.ts";
import type { KyselyDatabase } from "./client.ts";
import { SALES_INVOICE_SEND_VIAS } from "./invoice-automation.ts";
import type { Database } from "./types.ts";

/**
 * The documents that record a send to the customer, with the ways each goes
 * out (its `sendVia` check) and the reason a failed send records when its
 * error had none. A document joins by adding `sendQueuedAt`, `sentAt`,
 * `sentTo`, `sendError` and `sendVia` to its table and an entry here; the
 * writers below then refuse to compile for a table without those columns.
 */
export const SEND_TRACKED_DOCUMENTS = {
  salesInvoice: {
    sendVias: SALES_INVOICE_SEND_VIAS,
    failed: "The invoice did not go out"
  }
} as const;

export type SendTrackedTable = keyof typeof SEND_TRACKED_DOCUMENTS;

export type SendVia<T extends SendTrackedTable> =
  (typeof SEND_TRACKED_DOCUMENTS)[T]["sendVias"][number];

/** One document of a send-tracked table. */
export type SendDocument<T extends SendTrackedTable = SendTrackedTable> = {
  table: T;
  companyId: string;
  id: string;
};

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

// `salesInvoiceSend:…` for an invoice: the key senders already deployed take.
const sendLockKey = ({ table, companyId, id }: SendDocument) =>
  `${table}Send:${companyId}:${id}`;

/**
 * Runs `send` while this caller holds the document's send lock, or returns
 * `{ locked: false }` without running it when another caller holds it.
 *
 * Senders that share no other lock (for an invoice: the daily recurring-billing
 * job, invoice-automate and a person's Send or Post) can each read an unsent
 * document and send it: the customer got it twice. Under the lock, `send` must
 * read `sentAt` again (another sender can finish between a caller's first read
 * and the lock) and skip a sent document. A sender that queues a send stamps
 * `sendQueuedAt` before the job takes the lock, so the document reads
 * "Sending…"; the job clears it when the send ends, sent or not. `sentAt`
 * means the document was sent, and a sender that dies or hangs leaves it
 * unsent, for a retry or a Send.
 */
export async function withSendLock<T>(
  db: Kysely<KyselyDatabase>,
  document: SendDocument,
  send: () => Promise<T>,
  options?: SendLockOptions
): Promise<AdvisoryLock<T>> {
  return withAdvisoryLock(db, sendLockKey(document), send, {
    holdLimit: options?.holdLimit ?? SEND_LOCK_HOLD_LIMIT
  });
}

/**
 * `withSendLock` for a job: waits for another sender to finish instead of
 * returning at once. The job then reads `sentAt` under the lock and skips a
 * document the other sender sent, or sends one it did not (it failed, or its
 * worker died). Returning "not sent" at once instead left the job's step done
 * with nothing sent, and nothing sent the document after a failed holder. A
 * wait longer than SEND_LOCK_WAIT throws (lock_timeout), so the step fails
 * and Inngest retries it.
 */
export async function waitForSendLock<T>(
  db: Kysely<KyselyDatabase>,
  document: SendDocument,
  send: () => Promise<T>,
  options?: SendLockOptions
): Promise<T> {
  const sent = await withAdvisoryLock(db, sendLockKey(document), send, {
    wait: SEND_LOCK_WAIT,
    holdLimit: options?.holdLimit ?? SEND_LOCK_HOLD_LIMIT
  });
  if (!sent.locked) throw new Error("The send lock was not taken");
  return sent.result;
}

// The only writers of a document's send state (`sendQueuedAt`, `sentAt`,
// `sentTo`, `sendError`, `sendVia`), so each guard is written once. They
// write through the Supabase client, not `db`: a sender holds the send lock
// on one of `db`'s connections, and a second one per sender could drain the
// pool. Each returns the query: `{ data, error }`, `data` the rows it changed.

type Client = SupabaseClient<Database>;

type SendState = {
  sendQueuedAt?: string | null;
  sentAt?: string | null;
  sentTo?: string | null;
  sendError?: string | null;
  sendVia?: string | null;
};

/** Whose send a write ends: a person's queued Send (`sendQueuedAt`), or one
 *  no queue owns (a scheduled run, or what a Post itself sends). */
export type SendOwner = { queuedAt: string } | "automatic";

/** The reason a failed send records: never empty, which would read as no error. */
export function sendFailureReason(table: SendTrackedTable, sendError: string) {
  return sendError.trim() || SEND_TRACKED_DOCUMENTS[table].failed;
}

const update = (
  client: Client,
  document: SendDocument,
  values: SendState,
  options?: { count: "exact" }
) =>
  client
    .from(document.table)
    .update(values, options)
    .eq("id", document.id)
    .eq("companyId", document.companyId);

/**
 * Queues a person's send: the document reads "Sending…" until the job ends
 * this queue (`queuedAt`). `count` is 0 when it was sent meanwhile, or when a
 * send queued at or after `inFlightSince` may still be running: in one write,
 * so two callers cannot both queue.
 */
export function queueSend<T extends SendTrackedTable>(
  client: Client,
  document: SendDocument<T>,
  args: { queuedAt: string; sendVia: SendVia<T>; inFlightSince: string }
) {
  // A count, not the rows: PostgREST 13 applies an `or` again to the rows an
  // update returns, and the new queue time fails it.
  return update(
    client,
    document,
    { sendQueuedAt: args.queuedAt, sendError: null, sendVia: args.sendVia },
    { count: "exact" }
  )
    .is("sentAt", null)
    .or(`sendQueuedAt.is.null,sendQueuedAt.lt."${args.inFlightSince}"`);
}

/** Records a send the customer got, and ends any queue. */
export function stampSent<T extends SendTrackedTable>(
  client: Client,
  document: SendDocument<T>,
  args: { sentAt: string; sentTo: string; sendVia: SendVia<T> }
) {
  return update(client, document, {
    sentAt: args.sentAt,
    sentTo: args.sentTo,
    sendVia: args.sendVia,
    sendError: null,
    sendQueuedAt: null
  }).select("id");
}

/**
 * Records a failed send of an unsent document, never with an empty reason,
 * and ends its queue. A person's Send owns the document's state until it
 * ends: its failure writes only while its queue is still the document's, and
 * an automatic send's only while no Send is queued.
 */
export function stampSendFailed<T extends SendTrackedTable>(
  client: Client,
  document: SendDocument<T>,
  args: { sendError: string; owner: SendOwner; sendVia?: SendVia<T> }
) {
  const failed = update(client, document, {
    sendError: sendFailureReason(document.table, args.sendError),
    sendQueuedAt: null,
    ...(args.sendVia ? { sendVia: args.sendVia } : {})
  }).is("sentAt", null);
  return (
    args.owner === "automatic"
      ? failed.is("sendQueuedAt", null)
      : failed.eq("sendQueuedAt", args.owner.queuedAt)
  ).select("id");
}

/** Ends a person's queued send that its run left open; a newer queue stays. */
export function clearSendQueue(
  client: Client,
  document: SendDocument,
  queuedAt: string
) {
  return update(client, document, { sendQueuedAt: null })
    .eq("sendQueuedAt", queuedAt)
    .select("id");
}
