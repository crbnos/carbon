// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { expect, it } from "vitest";
import { bankFeedAction, bankFeedGate } from "./accounting.models";

// The linked register and its reconciliations have separate grants.
it.each([
  ["view", "View"],
  ["link", "Create"],
  ["exchange", "Create"],
  ["repair", "Create"],
  ["accounts", "Create"],
  ["preview", "Create"],
  ["connect", "Create"],
  ["sync", "Create"],
  ["resolve", "Full"],
  ["unlink", "Full"],
  ["disconnect", "Full"]
] as const)(
  "%s requires register access and %s on reconciliation",
  (intent, level) => {
    expect(bankFeedGate(intent)).toEqual(
      Permissions.all(
        Permissions.Accounting.CompanyBankAccounts.View,
        Permissions.Accounting.BankReconciliation[level]
      )
    );
  }
);

it("requires a preview key to confirm a new feed", () => {
  const mapping = {
    connectionId: "bank",
    accountRef: "checking",
    bankAccountId: "register",
    startDate: "2026-02-28"
  };
  const preview = { ...mapping, intent: "preview" };
  const connect = { ...mapping, intent: "connect" };
  expect(bankFeedAction.parse(preview)).toEqual(preview);
  expect(bankFeedAction.safeParse(connect).success).toBe(false);
  expect(
    bankFeedAction.safeParse({ ...preview, startDate: "2026-02-29" }).success
  ).toBe(false);
  expect(bankFeedAction.parse({ ...connect, previewKey: "proof" })).toEqual({
    ...connect,
    previewKey: "proof"
  });
});

it("requires an explanation to resolve a changed transaction", () => {
  const review = { intent: "resolve", reviewId: "change" };
  expect(bankFeedAction.safeParse({ ...review, resolution: " " }).success).toBe(
    false
  );
  expect(
    bankFeedAction.parse({ ...review, resolution: " Bank reversed the fee. " })
  ).toEqual({
    ...review,
    resolution: "Bank reversed the fee."
  });
});

it("keeps a bank login repair separate from a new link and ignores client authority", () => {
  const values = {
    connectionId: "existing",
    publicToken: "one-time",
    companyId: "other-company",
    userId: "other-user",
    origin: "https://example.com"
  };
  expect(bankFeedAction.parse({ ...values, intent: "exchange" })).toEqual({
    intent: "exchange",
    publicToken: "one-time"
  });
  expect(bankFeedAction.parse({ ...values, intent: "repair" })).toEqual({
    intent: "repair",
    connectionId: "existing"
  });
});
