// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * The journal that brings an accounting system from another system's booking of
 * a bill to Carbon's.
 *
 * When a spend platform posts payables, its bill is in the accounting system at
 * the platform's coding, and Carbon's invoice journal is not sent. The two can
 * differ: Carbon splits a price difference between stock, variance and a
 * project, and a person can code the bill to the wrong account. The adjustment
 * is Carbon's invoice journal with its payables lines replaced by credits to
 * the accounts the platform coded the bill to. The supplier's balance stays the
 * platform's, and a bill both sides book alike nets to nothing.
 */

import type { KyselyDatabase } from "@carbon/database/client";
import { distributeRoundingResidual, round } from "@carbon/database/precision";
import { type Kysely, sql } from "kysely";
import { z } from "zod";
import type { Accounting } from "./types";

/** Mapping entity types of a bill another system posted: standing, and voided. */
export const EXTERNAL_BILL_ENTITIES = ["bill", "voidedBill"] as const;

/** How the other system coded a bill, in the bill's currency. */
export const ExternalBillCodingSchema = z.object({
  currencyCode: z.string(),
  coding: z.array(
    z.object({
      /** The account's id in the accounting system. */
      accountId: z.string().nullable(),
      accountName: z.string().nullable(),
      amount: z.number()
    })
  )
});

export type ExternalBillCoding = z.infer<typeof ExternalBillCodingSchema>;

/** The coding a bill mapping recorded, or null for any other bill mapping. */
export function readExternalBillCoding(
  metadata: unknown
): ExternalBillCoding | null {
  const parsed = ExternalBillCodingSchema.safeParse(
    (metadata as { importedBill?: unknown } | null)?.importedBill
  );
  return parsed.success ? parsed.data : null;
}

/** A bill another system posted, behind one Carbon invoice journal. */
export type ExternalBill = ExternalBillCoding & {
  readableId: string;
  supplierReference: string | null;
  /** The day the other system's bill is dated, for its exchange rate. */
  billDate: string | null;
  baseCurrencyCode: string;
};

/**
 * The other system's bill behind an invoice journal, or null when the journal's
 * invoice is Carbon's own. The void's journal names the same invoice.
 */
export async function loadExternalBill(
  database: Kysely<KyselyDatabase>,
  args: { companyId: string; journalId: string }
): Promise<ExternalBill | null> {
  const row = await database
    .selectFrom("journalLine as line")
    .innerJoin("purchaseInvoice as invoice", (join) =>
      join
        .onRef("invoice.id", "=", "line.documentId")
        .onRef("invoice.companyId", "=", "line.companyId")
    )
    .innerJoin("externalIntegrationMapping as mapping", (join) =>
      join
        .onRef("mapping.entityId", "=", "invoice.id")
        .onRef("mapping.companyId", "=", "invoice.companyId")
    )
    .innerJoin("company", "company.id", "invoice.companyId")
    .select([
      "invoice.invoiceId",
      "invoice.supplierReference",
      "invoice.dateIssued",
      "invoice.postingDate",
      "company.baseCurrencyCode",
      "mapping.metadata"
    ])
    .where("line.companyId", "=", args.companyId)
    .where("line.journalId", "=", args.journalId)
    .where("line.documentType", "=", "Invoice")
    .where("mapping.entityType", "in", [...EXTERNAL_BILL_ENTITIES])
    .where(sql<boolean>`"mapping"."metadata"->'importedBill' IS NOT NULL`)
    .limit(1)
    .executeTakeFirst();
  const coding = readExternalBillCoding(row?.metadata);
  if (!row || !coding) return null;
  return {
    ...coding,
    readableId: row.invoiceId,
    supplierReference: row.supplierReference,
    billDate: row.dateIssued ?? row.postingDate,
    baseCurrencyCode: row.baseCurrencyCode
  };
}

const CENTS = 2;
const cents = (amount: number) => round(amount * 10 ** CENTS, 0);
const fromCents = (amount: number) => round(amount / 10 ** CENTS, CENTS);

type Line = Accounting.JournalEntryLine;

/**
 * Carbon's invoice lines with the payables replaced by what the other system
 * debited. Amounts are debit-signed, in the base currency.
 *
 * @param args.remoteAccountOf - The accounting system's id of a Carbon account.
 * Lines are netted by it, because several Carbon accounts can be one account
 * there.
 * @param args.booked - What the other system debited, by the accounting
 * system's account id. Positive for a bill, whatever the journal's side.
 * @param args.exchange - The Carbon accounts that take what the two exchange
 * rates differ by. Null when the bill is in the base currency.
 * @returns The lines to send, empty when both sides booked the bill alike. A
 * line on an account only the accounting system knows carries
 * {@link remoteAccountKey} as its account.
 */
export function buildBillAdjustmentLines(args: {
  lines: readonly Line[];
  payablesAccountIds: ReadonlySet<string>;
  remoteAccountOf: (accountId: string) => string | undefined;
  booked: readonly { accountId: string; amount: number; description: string }[];
  exchange: { gainAccountId: string; lossAccountId: string } | null;
}): Line[] {
  const payables = args.lines.filter(
    (line) => line.accountId && args.payablesAccountIds.has(line.accountId)
  );
  const own = args.lines
    .filter((line) => !payables.includes(line))
    .map((line) => ({ ...line, amount: cents(line.amount) }));
  // A bill credits payables; its void debits them.
  const side =
    payables.reduce((sum, line) => sum + line.amount, 0) > 0 ? 1 : -1;

  for (const [index, entry] of args.booked.entries()) {
    let left = cents(entry.amount);
    for (const line of own) {
      if (left === 0) break;
      if (!line.accountId) continue;
      if (args.remoteAccountOf(line.accountId) !== entry.accountId) continue;
      // Only an amount on the other side of the books cancels this one.
      const debit = -side * line.amount;
      if (debit * left <= 0) continue;
      const taken = Math.sign(left) * Math.min(Math.abs(debit), Math.abs(left));
      line.amount += side * taken;
      left -= taken;
    }
    if (left !== 0) {
      own.push({
        id: `booked-${index}`,
        accountId: remoteAccountKey(entry.accountId),
        amount: side * left,
        description: entry.description
      });
    }
  }

  const rest = own.reduce((sum, line) => sum + line.amount, 0);
  if (rest !== 0) {
    if (args.exchange) {
      own.push({
        id: "exchange",
        // The void credits the account the bill debited, so both use one test.
        accountId:
          side * rest > 0
            ? args.exchange.lossAccountId
            : args.exchange.gainAccountId,
        amount: -rest,
        description: "Exchange rate difference on the bill"
      });
    } else {
      // Carbon's lines carry more decimals than the accounting system keeps;
      // rounding each can leave a cent or two. The largest line takes it.
      const largest = own.reduce<Line | null>(
        (best, line) =>
          !best || Math.abs(line.amount) > Math.abs(best.amount) ? line : best,
        null
      );
      if (largest && Math.abs(rest) <= args.lines.length + args.booked.length)
        largest.amount -= rest;
    }
  }
  return own
    .filter((line) => line.amount !== 0)
    .map((line) => ({ ...line, amount: fromCents(line.amount) }));
}

/** Stands for an account that only the accounting system knows. */
export const remoteAccountKey = (remoteAccountId: string) =>
  `remote:${remoteAccountId}`;

/**
 * What the other system debited, in the base currency.
 *
 * @param total - The bill's payables in Carbon, in the base currency. With no
 * `rate` the coding adds up to it to the cent.
 * @param rate - Base units for one unit of the bill's currency, as the
 * accounting system converted the bill. Null for a base currency bill.
 * @throws When the coding and the payables differ by more than rounding.
 */
export function bookedAmounts(
  coding: ExternalBillCoding["coding"],
  total: number,
  rate: number | null
): number[] {
  if (rate !== null) {
    return coding.map((line) => fromCents(cents(line.amount * rate)));
  }
  return distributeRoundingResidual(
    coding.map((line) => line.amount),
    total,
    CENTS
  );
}
