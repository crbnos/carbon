// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { LedgerProfile } from "../../../../core/organization-change";
import {
  emptyDocumentSkip,
  qboCurrencyRefusal,
  qboCurrencyUndecided,
  qboPartyCurrencyRef
} from "../shared";

const profile = (overrides: Partial<LedgerProfile> = {}): LedgerProfile => ({
  homeCurrency: "USD",
  multiCurrency: false,
  salesTax: "classic",
  tracksInventory: false,
  checkedAt: "2026-12-07T08:00:00.000Z",
  ...overrides
});

describe("qboCurrencyRefusal", () => {
  // Live: a EUR invoice of 921.50 (1,000.00 USD in Carbon) was booked as
  // 921.50 USD while multicurrency was off.
  it("refuses a foreign-currency document while multicurrency is off, naming the setting", () => {
    expect(
      qboCurrencyRefusal(profile(), {
        currencyCode: "eur",
        subject: "invoice AR000025"
      })
    ).toEqual({
      errorCode: "PROVIDER_SETTING",
      warning: true,
      message:
        "Cannot sync invoice AR000025 in EUR: multicurrency is off in QuickBooks Online, so it would book the EUR amounts as USD. Turn on multicurrency in QuickBooks Online (Settings, Advanced, Currency), then retry.",
      metadata: { currencyCode: "EUR", homeCurrency: "USD" }
    });
  });

  it.each([
    {
      case: "a home-currency document",
      ledger: profile(),
      currencyCode: "USD"
    },
    {
      case: "a foreign document with multicurrency on",
      ledger: profile({ multiCurrency: true }),
      currencyCode: "EUR"
    },
    {
      case: "a base-currency document of a company with no ledger profile",
      ledger: null,
      currencyCode: "USD"
    },
    {
      case: "a company that reports no multicurrency switch",
      ledger: profile({ multiCurrency: null }),
      currencyCode: "EUR"
    }
  ])("lets $case go", ({ ledger, currencyCode }) => {
    expect(
      qboCurrencyRefusal(ledger, { currencyCode, subject: "invoice AR000001" })
    ).toBeNull();
  });
});

describe("qboPartyCurrencyRef", () => {
  // Live: a EUR customer created as USD made every EUR invoice for it fail,
  // and QuickBooks cannot change a party's currency afterwards.
  it("creates a foreign party in its own currency when multicurrency is on", () => {
    expect(
      qboPartyCurrencyRef(profile({ multiCurrency: true }), "eur")
    ).toEqual({ value: "EUR" });
  });

  it.each([
    {
      case: "a home-currency party",
      ledger: profile({ multiCurrency: true }),
      currency: "USD"
    },
    { case: "multicurrency off", ledger: profile(), currency: "EUR" },
    { case: "no ledger profile", ledger: null, currency: "USD" }
  ])("sends no currency for $case", ({ ledger, currency }) => {
    expect(qboPartyCurrencyRef(ledger, currency)).toBeUndefined();
  });
});

describe("qboCurrencyUndecided", () => {
  it.each([
    {
      case: "a foreign record checked against a stored profile with multicurrency off",
      stored: profile(),
      currencyCode: "EUR"
    },
    {
      case: "a foreign record checked against a stored profile with no multicurrency switch, as Preferences read now would",
      stored: profile({ multiCurrency: null }),
      currencyCode: "EUR"
    },
    {
      case: "a record in the base currency, with no profile stored",
      stored: null,
      currencyCode: "usd"
    },
    { case: "a record with no currency", stored: null, currencyCode: null }
  ])("decides $case", ({ stored, currencyCode }) => {
    expect(
      qboCurrencyUndecided(stored, { currencyCode, baseCurrencyCode: "USD" })
    ).toBe(false);
  });

  // With nothing stored, Carbon cannot tell whether QuickBooks keeps a
  // foreign currency: sending it could book EUR amounts as dollars, and a
  // party created now keeps the wrong currency for good.
  it.each([
    { case: "a foreign record", baseCurrencyCode: "USD" },
    { case: "a company with no base currency", baseCurrencyCode: null }
  ])(
    "waits for Preferences for $case with no profile stored",
    ({ baseCurrencyCode }) => {
      expect(
        qboCurrencyUndecided(null, { currencyCode: "EUR", baseCurrencyCode })
      ).toBe(true);
    }
  );
});

describe("emptyDocumentSkip", () => {
  // An empty bill parked as an unmapped account, sending the user to the
  // account mapping for a bill that books nothing.
  it("skips a posted document with no lines", () => {
    expect(
      emptyDocumentSkip({ label: "bill", number: "AP000001", lineCount: 0 })
    ).toBe("The bill AP000001 has no lines, so there is nothing to send");
  });

  it("sends a document with lines", () => {
    expect(
      emptyDocumentSkip({ label: "invoice", number: "AR000001", lineCount: 1 })
    ).toBeNull();
  });
});
