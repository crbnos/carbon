// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  rampBillPaymentAccounts,
  rampBillPaymentAccountsShown,
  rampBillPaymentFallbacksCleared,
  rampBooksPaymentsOnCompletion,
  resolveRampCapabilities
} from "../modes";

// A bill adjustment corrects the booking Ramp made in the accounting system.
// Sent to a ledger Ramp does not book into, it would correct a bill that is
// not there.
function adjusts(
  overrides: Record<string, unknown>,
  context?: { accountingIntegrationId?: string }
) {
  const capabilities = resolveRampCapabilities(
    { syncMode: "push-only", pushBillAdjustments: true, ...overrides },
    context
  );
  return capabilities.adjustedLedgerFamilies ?? [];
}

describe("resolveRampCapabilities", () => {
  it("adjusts payables when the accounting integration holds Ramp's connection", () => {
    expect(
      adjusts(
        { accountingConnectionProvider: "QuickBooks Online" },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual(["ap"]);
  });

  it("adjusts nothing when another system holds Ramp's connection", () => {
    expect(
      adjusts(
        { accountingConnectionProvider: "Xero" },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual([]);
  });

  it("keeps adjusting on an install that has not read the holder", () => {
    expect(adjusts({}, { accountingIntegrationId: "quickbooks" })).toEqual([
      "ap"
    ]);
  });

  it("lets the switch alone decide when no company context is given", () => {
    expect(adjusts({ accountingConnectionProvider: "Xero" })).toEqual(["ap"]);
  });

  it("adjusts nothing with the switch off", () => {
    expect(
      adjusts(
        {
          accountingConnectionProvider: "QuickBooks Online",
          pushBillAdjustments: false
        },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual([]);
  });
});

// An install that ran in provider mode first and was reconnected push-only: it
// still stores the provider pair, which the push-only form does not offer.
const changedMode = {
  syncMode: "push-only",
  statementBankAccountId: "bank-old",
  cardLiabilityAccountId: "card-old"
} as const;

describe("bill payment accounts of an install that changed mode", () => {
  it("pays from the earlier mode's accounts while its own are not set", () => {
    expect(rampBillPaymentAccounts(changedMode)).toEqual({
      bankAccountId: "bank-old",
      cardAccountId: "card-old"
    });
  });

  it("shows the accounts a run pays from in the settings form", () => {
    expect(rampBillPaymentAccountsShown(changedMode)).toEqual({
      billPaymentBankAccountId: "bank-old",
      billPaymentCardAccountId: "card-old"
    });
    expect(
      rampBillPaymentAccountsShown({
        ...changedMode,
        billPaymentBankAccountId: "bank-new"
      })
    ).toEqual({
      billPaymentBankAccountId: "bank-new",
      billPaymentCardAccountId: "card-old"
    });
  });

  it("leaves the form alone in provider mode, which offers its own accounts", () => {
    expect(
      rampBillPaymentAccountsShown({ ...changedMode, syncMode: "provider" })
    ).toEqual({});
    expect(
      rampBillPaymentAccountsShown({
        statementBankAccountId: "bank-old",
        cardLiabilityAccountId: "card-old"
      })
    ).toEqual({});
  });

  it.each([
    ["an empty string", ""],
    ["null", null],
    ["undefined", undefined]
  ])("clears the fallback of an account saved blank as %s", (_, blank) => {
    expect(
      rampBillPaymentFallbacksCleared({
        ...changedMode,
        billPaymentBankAccountId: blank,
        billPaymentCardAccountId: "card-new"
      })
    ).toEqual(["statementBankAccountId"]);
  });

  it("clears nothing in provider mode, where the fallback accounts are its own", () => {
    expect(
      rampBillPaymentFallbacksCleared({
        ...changedMode,
        syncMode: "provider",
        billPaymentBankAccountId: "",
        billPaymentCardAccountId: ""
      })
    ).toEqual([]);
  });
});

// Where Ramp posts its payments to another ledger, Carbon must date them as
// that ledger does, or payables and bank differ between the two at month end.
describe("the day a Ramp bill payment is booked", () => {
  it("is its completion day only where another system books Ramp's payables", () => {
    expect(rampBooksPaymentsOnCompletion({ syncMode: "push-only" })).toBe(true);
    expect(rampBooksPaymentsOnCompletion({ syncMode: "provider" })).toBe(false);
    // An install that stored no mode keeps the day it always used.
    expect(rampBooksPaymentsOnCompletion({})).toBe(false);
  });
});
