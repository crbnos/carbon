// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Which ledger profile decides whether QuickBooks keeps a document's currency:
// Preferences read now, the stored profile, or the company's base currency.
// QuickBooks' HTTP API is the faked boundary.

import {
  assertQboKeepsCurrency,
  JournalEntrySyncError,
  RatelimitError
} from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import type { Company } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, vi } from "vitest";

/** QuickBooks' answer to a read of Preferences. */
let preferences: () => Response;
const multicurrency = (enabled: boolean) => () =>
  jsonResponse({
    Preferences: {
      CurrencyPrefs: {
        MultiCurrencyEnabled: enabled,
        HomeCurrency: { value: "USD" }
      }
    }
  });
const unreadable = () => jsonResponse({ Fault: {} }, 500);

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return realFetch(input, init);
    if (url.pathname.endsWith("/preferences")) return preferences();
    throw new Error(`The fake QuickBooks has no ${url.pathname}`);
  }
);
afterAll(() => vi.unstubAllGlobals());

/** The company's QuickBooks install, with a ledger profile stored or none. */
async function install(
  company: Company,
  ledgerProfile?: { multiCurrency: boolean | null }
) {
  await company.db
    .insertInto("companyIntegration")
    .values({
      id: "quickbooks",
      companyId: company.companyId,
      active: true,
      metadata: JSON.stringify({
        settings: ledgerProfile
          ? {
              ledgerProfile: {
                homeCurrency: "USD",
                checkedAt: "2026-12-01T00:00:00Z",
                ...ledgerProfile
              }
            }
          : {}
      })
    })
    .execute();
}

/** Whether a document in `currencyCode` may go to QuickBooks. */
const check = (company: Company, currencyCode: string) =>
  assertQboKeepsCurrency(
    {
      provider: qboProvider({ companyId: company.companyId }),
      database: company.db,
      companyId: company.companyId
    },
    { currencyCode, subject: "invoice INV-1" }
  ).then(
    () => "sent",
    (error: unknown) =>
      error instanceof JournalEntrySyncError
        ? error.failure.errorCode
        : error instanceof RatelimitError
          ? "retried"
          : Promise.reject(error)
  );

test("Preferences read now decide over the stored profile", async ({
  company
}) => {
  await install(company, { multiCurrency: false });
  preferences = multicurrency(true);

  expect(await check(company, "EUR")).toBe("sent");
});

// With Preferences unreadable, a stored profile with multicurrency unknown
// held every foreign document, where Preferences saying the same let it go.
test.for([
  ["multicurrency off", false, "PROVIDER_SETTING"],
  ["multicurrency unknown", null, "sent"]
] as const)(
  "with Preferences unreadable, a stored profile with %s decides as Preferences would",
  async ([, multiCurrency, outcome], { company }) => {
    await install(company, { multiCurrency });
    preferences = unreadable;

    expect(await check(company, "EUR")).toBe(outcome);
  }
);

test("with Preferences unreadable and no profile stored, a base-currency document goes and a foreign one waits", async ({
  company
}) => {
  await install(company);
  preferences = unreadable;

  expect([await check(company, "USD"), await check(company, "EUR")]).toEqual([
    "sent",
    "retried"
  ]);
});
