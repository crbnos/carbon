// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { invoiceEmailBcc, invoiceEmailCc } from "./invoice-send";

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

  // The person chose the CC in the Send dialog: no default is added behind them.
  it("a chosen CC replaces the customer's and the company's default CC and the receivables mailbox", () => {
    expect(
      base({
        customerDefaultCc: ["boss@buyer.com"],
        chosen: ["cc@buyer.com"]
      })
    ).toEqual(["cc@buyer.com"]);
  });

  it("a chosen CC never repeats the recipient, and drops duplicates in any case", () => {
    expect(
      base({
        chosen: ["AP@buyer.com", "cc@buyer.com", " CC@buyer.com ", " "]
      })
    ).toEqual(["cc@buyer.com"]);
  });
});

describe("invoiceEmailBcc", () => {
  it("is the chosen BCC, then the sender's own copy", () => {
    expect(
      invoiceEmailBcc({
        to: "ap@buyer.com",
        cc: [],
        chosen: ["owner@seller.com"],
        senderEmail: "sender@seller.com"
      })
    ).toEqual({
      chosen: ["owner@seller.com"],
      senderCopy: "sender@seller.com"
    });
  });

  it("repeats no To or CC address, and no address twice, whatever its case", () => {
    expect(
      invoiceEmailBcc({
        to: "ap@buyer.com",
        cc: ["ops@seller.com"],
        chosen: [
          "AP@buyer.com",
          "ops@seller.com",
          " a@seller.com ",
          "A@seller.com"
        ],
        senderEmail: "a@seller.com"
      })
    ).toEqual({ chosen: ["a@seller.com"], senderCopy: null });
  });
});
