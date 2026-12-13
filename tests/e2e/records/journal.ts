// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { RecordContext } from "@carbon/testing/helpers";

type Amounts = { debit: number } | { credit: number };

/** The ledger entry of the document at `page`, by account number, and the
 *  day it is posted on when `postedOn` (YYYY-MM-DD) is given. */
export async function expectJournal(
  { app, ui }: RecordContext,
  page: string,
  accounts: Record<string, Amounts>,
  postedOn?: string
) {
  await app.goto(page);
  const document = await ui.title();
  await app.goto(`/x/accounting/journals?search=${document}`);
  // The search leaves the document's own journal entries.
  if (postedOn) await ui.sees(postedOn);
  await ui.named("JE-").click();
  await expectLines({ app, ui }, accounts);
}

/** The lines of the journal entry open on the page, by account number. */
export async function expectLines(
  { ui }: RecordContext,
  accounts: Record<string, Amounts>
) {
  for (const [account, amounts] of Object.entries(accounts)) {
    await ui.line(account).shows(amounts);
  }
}
