// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { LedgerProfile } from "../../../../core/models";
import { qboCurrencyRefusal, qboPartyCurrencyRef } from "../shared";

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
      case: "a company whose preferences could not be read",
      ledger: null,
      currencyCode: "EUR"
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
    { case: "an unread profile", ledger: null, currency: "EUR" }
  ])("sends no currency for $case", ({ ledger, currency }) => {
    expect(qboPartyCurrencyRef(ledger, currency)).toBeUndefined();
  });
});
