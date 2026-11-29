// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { invoiceEmailCc, isPostedSalesInvoice } from "./automate-invoice";

// Posting, filing and sending are in the ERP's database tests
// (automate-invoice.test.ts).

describe("invoiceEmailCc", () => {
  const base = (
    overrides: Partial<Parameters<typeof invoiceEmailCc>[0]> = {}
  ) =>
    invoiceEmailCc({
      to: "ap@buyer.com",
      customerDefaultCc: null,
      companyDefaultCc: ["ops@acme.com"],
      receivablesEmail: "ar@acme.com",
      ...overrides
    });

  it.each([
    [
      "the company's when the customer has none",
      {},
      ["ops@acme.com", "ar@acme.com"]
    ],
    [
      "the customer's instead of the company's",
      { customerDefaultCc: ["boss@buyer.com"] },
      ["boss@buyer.com", "ar@acme.com"]
    ],
    [
      "the recipient never, however written",
      { customerDefaultCc: ["boss@buyer.com", "AP@buyer.com"] },
      ["boss@buyer.com", "ar@acme.com"]
    ],
    [
      "no address twice, and no blank one",
      { companyDefaultCc: ["AR@acme.com", " ", "ops@acme.com "] },
      ["AR@acme.com", "ops@acme.com"]
    ],
    [
      "no one when neither has any",
      { companyDefaultCc: null, receivablesEmail: null },
      []
    ]
  ])("copies %s", (_, overrides, cc) => {
    expect(base(overrides)).toEqual(cc);
  });
});

describe("isPostedSalesInvoice", () => {
  it.each([
    [null, false],
    ["Draft", false],
    ["Pending", false],
    ["Voided", false],
    ["Submitted", true],
    ["Paid", true]
  ] as const)("reads %s as posted: %s", (status, posted) => {
    expect(isPostedSalesInvoice(status)).toBe(posted);
  });
});
