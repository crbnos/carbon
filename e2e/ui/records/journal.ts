// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

/** What a document put in the general ledger: account number to amount. */
export async function journalOf(
  documentId: string,
  { db, company }: RecordContext
) {
  const lines = await db
    .selectFrom("journalLine")
    .innerJoin("account", "account.id", "journalLine.accountId")
    .where("journalLine.documentId", "=", documentId)
    .where("journalLine.companyId", "=", company.id)
    .groupBy("account.number")
    .select(({ fn }) => [
      "account.number",
      fn.sum<number>("journalLine.amount").as("amount")
    ])
    .execute();
  return Object.fromEntries(
    lines.map(({ number, amount }) => [number, amount])
  );
}
