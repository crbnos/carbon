// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

type Amounts = { debit: number } | { credit: number };

/** The ledger entry of the document at `page`, by account number. */
export async function expectJournal(
  { app, ui }: RecordContext,
  page: string,
  accounts: Record<string, Amounts>
) {
  await app.open(page);
  const document = await ui.text("record.title").read();
  await app.open(`/x/accounting/journals?search=${document}`);
  await ui.named("JE-").tap();
  for (const [account, amounts] of Object.entries(accounts)) {
    await ui.row("journalEntry.line", account).shows(amounts);
  }
}
