// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  SEND_TRACKED_DOCUMENTS,
  sendFailureReason
} from "@carbon/database/document-send";
import { describe, expect, it } from "vitest";
import { isPostedSalesInvoice, sendErrorText } from "./automate-invoice";

// Posting, filing and sending are in the ERP's database tests
// (automate-invoice.test.ts).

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

describe("sendErrorText", () => {
  it("says why a refused connection failed, from each address tried", () => {
    const refused = new AggregateError([
      new Error("connect ECONNREFUSED 127.0.0.1:2500"),
      new Error("connect EHOSTUNREACH ::1:2500")
    ]);
    expect(sendErrorText(refused)).toBe(
      "connect ECONNREFUSED 127.0.0.1:2500; connect EHOSTUNREACH ::1:2500"
    );
  });

  it.each([
    ["an error with no message", new Error("")],
    ["an empty text", "  "],
    ["nothing", undefined]
  ])("is never empty: %s reads as the email not going out", (_, error) => {
    // The invoice's writer records this reason.
    expect(sendFailureReason("salesInvoice", sendErrorText(error))).toBe(
      SEND_TRACKED_DOCUMENTS.salesInvoice.failed
    );
  });
});
