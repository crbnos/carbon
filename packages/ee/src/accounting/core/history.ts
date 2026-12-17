// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import {
  type Database,
  fetchAllByIds,
  fetchAllFromTable
} from "@carbon/database";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import {
  purchaseInvoiceStatus,
  salesInvoiceStatus
} from "@carbon/database/lifecycle";
import { chunkArray } from "@carbon/utils/arrays";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAYMENT_PUSH_PROVIDERS } from "./payment-syncer";
import { resolveSyncConfig } from "./service";

/** The filters a history read applies to its PostgREST query. */
type HistoryQuery = {
  eq(column: string, value: string): HistoryQuery;
  in(column: string, values: readonly string[]): HistoryQuery;
  gte(column: string, value: string): HistoryQuery;
  lt(column: string, value: string): HistoryQuery;
  is(column: string, value: null): HistoryQuery;
  order(column: string, options: { ascending: boolean }): HistoryQuery;
};

/** Rows read by their own id: at most this many ids per request. */
const ID_CHUNK = 100;

/** The records a history send asks the reconciler about, by entity type. */
export type HistoryCandidates = {
  invoice: string[];
  bill: string[];
  creditMemo: string[];
  supplierCredit: string[];
  payment: string[];
  journalEntry: string[];
};

const paymentPushProviders: ReadonlySet<string> = PAYMENT_PUSH_PROVIDERS;

/** Which entity types the integration sends, so the count matches the send. */
export type HistoryScope = Record<keyof HistoryCandidates, boolean>;

/** The entity types an accounting integration pushes, from its stored settings. */
export function historyScope(
  metadata: unknown,
  providerId: string
): HistoryScope {
  const { entities } = resolveSyncConfig(metadata);
  const pushes = (entityType: keyof typeof entities) =>
    entities[entityType]?.enabled === true &&
    entities[entityType]?.direction !== "pull-from-accounting";
  return {
    invoice: pushes("invoice"),
    bill: pushes("bill"),
    creditMemo: pushes("creditMemo"),
    supplierCredit: pushes("supplierCredit"),
    payment: paymentPushProviders.has(providerId),
    journalEntry: entities.journalEntry.enabled
  };
}

/**
 * What sending a company's history from a go-live date covers: invoices and
 * bills posted from that date, those posted before it that are still open,
 * every posted payment settling one of them or dated from that date, credit
 * memos and supplier credits from that date, and journals from that date.
 * An open document goes with its earlier cash payments, and with an earlier
 * credit applied only to documents being sent. A credit also applied to an
 * older closed document stays behind: sent whole, it would leave the party
 * more credit in the ledger than in Carbon.
 *
 * @throws when a read fails: a partial list would send part of the history
 * and report it as the whole.
 */
export async function collectHistoryCandidates(
  client: SupabaseClient<Database>,
  args: { companyId: string; fromDate: string; scope: HistoryScope }
): Promise<HistoryCandidates> {
  const { companyId, fromDate, scope } = args;
  const read = async <T extends { id: string }>(
    table: "salesInvoice" | "purchaseInvoice" | "memo" | "payment" | "journal",
    columns: string,
    filter: (query: HistoryQuery) => HistoryQuery
  ): Promise<T[]> => {
    const result = await fetchAllFromTable<T>(
      client,
      table,
      columns,
      (query: HistoryQuery) =>
        filter(query.eq("companyId", companyId)).order("id", {
          ascending: true
        })
    );
    if (result.error) {
      throw new Error(`Failed to read ${table} for the history send`);
    }
    return result.data ?? [];
  };

  const documents = async (
    table: "salesInvoice" | "purchaseInvoice",
    posted: readonly string[],
    open: readonly string[]
  ) => {
    const [fromGoLive, openBefore] = await Promise.all([
      read<{ id: string }>(table, "id", (query) =>
        query.in("status", posted).gte("postingDate", fromDate)
      ),
      read<{ id: string }>(table, "id", (query) =>
        query.in("status", open).lt("postingDate", fromDate)
      )
    ]);
    return [...new Set([...fromGoLive, ...openBefore].map((row) => row.id))];
  };

  const [invoice, bill] = await Promise.all([
    scope.invoice
      ? documents(
          "salesInvoice",
          salesInvoiceStatus.sets.swept,
          salesInvoiceStatus.sets.open
        )
      : Promise.resolve([]),
    scope.bill
      ? documents(
          "purchaseInvoice",
          purchaseInvoiceStatus.sets.swept,
          purchaseInvoiceStatus.sets.open
        )
      : Promise.resolve([])
  ]);

  // One table, two entity types: the memo's party decides which, as in the
  // outbound sweep. A memo has no posting date until posted; its memo date is
  // the one the sweep pages on.
  const memos =
    scope.creditMemo || scope.supplierCredit
      ? await read<{
          id: string;
          customerId: string | null;
          supplierId: string | null;
        }>("memo", "id, customerId, supplierId", (query) =>
          query.eq("status", "Posted").gte("memoDate", fromDate)
        )
      : [];
  const taken = new Set(memos.map((memo) => memo.id));
  for (const [on, target, party, ids] of [
    [scope.creditMemo, "targetSalesInvoiceId", "customerId", invoice],
    [scope.supplierCredit, "targetPurchaseInvoiceId", "supplierId", bill]
  ] as const) {
    if (!on) continue;
    const sent = new Set(ids);
    const applied = new Set<string>();
    const settlements = await fetchAllByIds(ids, (batch) =>
      client
        .from("invoiceSettlement")
        .select("memoId")
        .eq("companyId", companyId)
        .not("memoId", "is", null)
        .in(target, batch)
        .order("id")
    );
    if (settlements.error) {
      throw new Error("Failed to read credits for the history send");
    }
    for (const row of settlements.data) {
      if (row.memoId && !taken.has(row.memoId)) applied.add(row.memoId);
    }
    const pages = await Promise.all(
      chunkArray([...applied], ID_CHUNK).map((chunk) =>
        Promise.all([
          client
            .from("memo")
            .select("id, customerId, supplierId")
            .eq("companyId", companyId)
            .eq("status", "Posted")
            .not(party, "is", null)
            .in("id", chunk),
          fetchAllByIds(chunk, (batch) =>
            client
              .from("invoiceSettlement")
              .select("memoId, targetSalesInvoiceId, targetPurchaseInvoiceId")
              .eq("companyId", companyId)
              .in("memoId", batch)
              .order("id")
          )
        ])
      )
    );
    for (const [posted, uses] of pages) {
      if (posted.error || uses.error) {
        throw new Error("Failed to read credits for the history send");
      }
      const elsewhere = new Set(
        uses.data
          .filter((use) => !use[target] || !sent.has(use[target]))
          .map((use) => use.memoId)
      );
      memos.push(...posted.data.filter((memo) => !elsewhere.has(memo.id)));
    }
  }

  const payment = new Set<string>();
  if (scope.payment) {
    const dated = await read<{ id: string }>("payment", "id", (query) =>
      query.eq("status", "Posted").gte("postingDate", fromDate)
    );
    for (const row of dated) payment.add(row.id);
    // invoiceSettlement has four foreign keys to payment, so the payment's
    // status is read apart instead of embedded.
    const settling = new Set<string>();
    for (const [column, ids] of [
      ["targetSalesInvoiceId", invoice],
      ["targetPurchaseInvoiceId", bill]
    ] as const) {
      const settlements = await fetchAllByIds(ids, (batch) =>
        client
          .from("invoiceSettlement")
          .select("paymentId")
          .eq("companyId", companyId)
          .in(column, batch)
          .order("id")
      );
      if (settlements.error) {
        throw new Error("Failed to read settlements for the history send");
      }
      for (const row of settlements.data) {
        if (row.paymentId) settling.add(row.paymentId);
      }
    }
    const pages = await Promise.all(
      chunkArray([...settling], ID_CHUNK).map((chunk) =>
        client
          .from("payment")
          .select("id")
          .eq("companyId", companyId)
          .eq("status", "Posted")
          .in("id", chunk)
      )
    );
    for (const posted of pages) {
      if (posted.error) {
        throw new Error("Failed to read payments for the history send");
      }
      for (const row of posted.data ?? []) payment.add(row.id);
    }
  }

  const journalEntry = scope.journalEntry
    ? (
        await read<{ id: string }>("journal", "id", (query) =>
          query
            .in("status", [...GL_JOURNAL_STATUSES])
            .is("reversalOfId", null)
            .gte("postingDate", fromDate)
        )
      ).map((row) => row.id)
    : [];

  return {
    invoice,
    bill,
    creditMemo: scope.creditMemo
      ? memos.filter((memo) => memo.customerId).map((memo) => memo.id)
      : [],
    supplierCredit: scope.supplierCredit
      ? memos.filter((memo) => memo.supplierId).map((memo) => memo.id)
      : [],
    payment: [...payment],
    journalEntry
  };
}

/** One line a person reads before a history send starts. */
export function describeHistoryCandidates(
  candidates: HistoryCandidates,
  fromDate: string
): string {
  const parts = [
    [candidates.invoice.length, "invoice"],
    [candidates.bill.length, "bill"],
    [candidates.creditMemo.length + candidates.supplierCredit.length, "credit"],
    [candidates.payment.length, "payment"],
    [candidates.journalEntry.length, "journal"]
  ] as const;
  const listed = parts
    .filter(([count]) => count > 0)
    .map(([count, noun]) => `${count} ${noun}${count === 1 ? "" : "s"}`);
  if (listed.length === 0) {
    return `Nothing posted from ${fromDate}, and no open document before it, is left to send.`;
  }
  return `Sends ${listed.join(", ")}: posted from ${fromDate}, or posted before it and still open, with their cash payments and, where credits sync, the credits applied to them. Records already in the ledger are not sent again.`;
}
