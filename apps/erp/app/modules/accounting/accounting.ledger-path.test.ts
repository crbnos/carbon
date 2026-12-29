// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ExpandedClaims,
  holdsGate,
  type PageGate
} from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { ledgerPathFor } from "~/modules/accounting/accounting.utils";

/** Claims of a person holding View on `viewPages` in company-1. */
function viewClaims(...viewPages: string[]) {
  return Object.fromEntries(
    viewPages.map((page) => [
      page,
      { view: ["company-1"], create: [], update: [], delete: [] }
    ])
  ) as ExpandedClaims;
}

const holds = (claims: ExpandedClaims) => (gate: PageGate) =>
  holdsGate(claims, gate, "company-1");

// Every report links a row to its drawer through `ledgerPathFor` (`useLedgerPath`): the
// tree props take only its `LedgerPath`. Without the drawer's gate the link is not offered.
describe("the ledger drill-down link", () => {
  const to = (accountId: string) => `/x/ledger/${accountId}`;

  it("is not offered with Reporting or Chart of Accounts View alone", () => {
    expect(
      ledgerPathFor(
        holds(viewClaims("accounting.reporting", "accounting.chartOfAccounts")),
        to
      )
    ).toBeUndefined();
  });

  it("is offered with Journal Entries View", () => {
    expect(
      ledgerPathFor(
        holds(viewClaims("accounting.reporting", "accounting.journalEntries")),
        to
      )
    ).toBe(to);
  });
});
