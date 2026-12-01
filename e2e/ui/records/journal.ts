// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type RecordContext, rows } from "@carbon/testing/helpers";

/** What a document put in the general ledger: account number to amount. */
export async function journalOf(
  documentId: string,
  { db, company }: RecordContext
) {
  const lines = await rows(
    db
      .from("journalLine")
      .select("amount, account!journalLine_accountId_fkey(number)")
      .eq("documentId", documentId)
      .eq("companyId", company.id)
  );
  const byAccount: Record<string, number> = {};
  for (const line of lines) {
    const account = line.account?.number ?? "(no number)";
    byAccount[account] = (byAccount[account] ?? 0) + line.amount;
  }
  return byAccount;
}
