// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "vitest";
import { buildPostingDateChangeLines } from "~/modules/invoicing/invoicing.service";

type Line = Parameters<typeof buildPostingDateChangeLines>[0][number];

/** A posted invoice line: 60 of supplies, or the payable it is owed on. */
const line = (overrides: Partial<Line>): Line =>
  ({
    id: "line",
    journalId: "journal",
    accountId: "supplies",
    accountDefaultRole: null,
    accrual: false,
    description: "Supplies",
    amount: 60,
    quantity: 1,
    documentType: "Invoice",
    documentId: "invoice",
    externalDocumentId: "INV-1",
    documentLineReference: "invoice-line",
    journalLineReference: "reference",
    companyId: "company",
    ...overrides
  }) as Line;

// A payment sums an invoice's "Accounts Payable" lines to read what its
// payable carries: a renamed line on the day the invoice left would leave the
// payable counted twice.
test("the lines that leave a day negate each line under its own description, and the lines that arrive repeat it", () => {
  const keys = {
    accountDefaultRole: null,
    accrual: false,
    documentType: "Invoice",
    documentId: "invoice",
    externalDocumentId: "INV-1",
    documentLineReference: "invoice-line",
    journalLineReference: "reference",
    companyId: "company"
  };
  expect(
    buildPostingDateChangeLines([
      line({}),
      line({
        id: "payable",
        accountId: "payables",
        description: "Accounts Payable",
        amount: -60,
        accountDefaultRole: "payablesAccount"
      })
    ])
  ).toEqual({
    leaving: [
      {
        ...keys,
        accountId: "supplies",
        description: "Supplies",
        amount: -60,
        quantity: -1
      },
      {
        ...keys,
        accountId: "payables",
        accountDefaultRole: "payablesAccount",
        description: "Accounts Payable",
        amount: 60,
        quantity: -1
      }
    ],
    arriving: [
      {
        ...keys,
        accountId: "supplies",
        description: "Supplies",
        amount: 60,
        quantity: 1
      },
      {
        ...keys,
        accountId: "payables",
        accountDefaultRole: "payablesAccount",
        description: "Accounts Payable",
        amount: -60,
        quantity: 1
      }
    ]
  });
});
