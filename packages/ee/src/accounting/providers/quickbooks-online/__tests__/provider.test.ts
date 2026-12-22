// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteCreateKey } from "../../../core/create-key";
import { DEFAULT_SYNC_CONFIG } from "../../../core/models";
import type { ProviderCredentials } from "../../../core/types";
import { AccountingApiError } from "../../../core/utils";
import { jsonResponse } from "../../provider-test-fixture";
import {
  buildQboRequestId,
  buildQboSyncConfig,
  extractQboErrorDetails,
  isQboDuplicateNameError,
  type QboEnvironment,
  QboProvider,
  toQboRequestId
} from "../provider";

const REALM_ID = "9130357849328710";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";

function tokenResponse(accessToken: string, refreshToken: string): Response {
  return jsonResponse({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: 3600
  });
}

function makeProvider(environment?: QboEnvironment) {
  const onTokenRefresh = vi.fn(
    async (_creds: ProviderCredentials): Promise<void> => undefined
  );

  const provider = new QboProvider({
    companyId: "company-1",
    clientId: "client-id",
    clientSecret: "client-secret",
    accessToken: "stale-token",
    refreshToken: "stale-refresh",
    realmId: REALM_ID,
    environment,
    syncConfig: DEFAULT_SYNC_CONFIG,
    onTokenRefresh
  });

  return { provider, onTokenRefresh };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function requestUrl(callIndex: number): string {
  return decodeURIComponent(String(fetchMock.mock.calls[callIndex]?.[0]));
}

function requestInit(callIndex: number): RequestInit | undefined {
  return fetchMock.mock.calls[callIndex]?.[1];
}

describe("QboProvider retried creates", () => {
  const stable = buildQboRequestId("company-1", "customer", "cust-1");
  const attempt = buildQboRequestId(
    "company-1",
    "customer",
    "cust-1:attempt:op-1:2"
  );
  const requestIds = () =>
    fetchMock.mock.calls.map(([url]) =>
      new URL(String(url)).searchParams.get("requestid")
    );

  // The create reached QuickBooks under the stable key before the customer
  // was renamed: Intuit answers with that customer as it was sent, and the
  // rename is written over it instead of creating a second customer.
  // A refused create made nothing, and Intuit may answer the stable key with
  // that refusal again: this attempt sends its own key.
  // A server failure may have created the customer: a second key would make
  // a second one.
  // Intuit replays the stored response even after the record it names was
  // deleted in QuickBooks. Linked as is, the document is missing from the
  // ledger while Carbon shows it synced; updated, it fails on every retry.
  const deleted = () =>
    jsonResponse(
      {
        Fault: {
          Error: [{ Message: "Object Not Found", code: "610" }],
          type: "ValidationFault"
        }
      },
      400
    );

  it.each([
    {
      record: "bill",
      create: (provider: QboProvider, key: RemoteCreateKey) =>
        provider.createBill({ DocNumber: "AP1" } as never, key, {
          attemptKey: attempt,
          refresh: true
        }),
      envelope: "Bill"
    },
    {
      record: "journal entry",
      create: (provider: QboProvider, key: RemoteCreateKey) =>
        provider.createJournalEntry({ DocNumber: "JE1" } as never, key, {
          attemptKey: attempt,
          refresh: false
        }),
      envelope: "JournalEntry"
    }
  ])(
    "creates a $record an earlier attempt made and someone since deleted again, under one key on every attempt",
    async ({ create, envelope }) => {
      const replacementKeys: Array<string | null> = [];
      for (const run of [1, 2]) {
        fetchMock.mockReset();
        fetchMock
          .mockResolvedValueOnce(
            jsonResponse({ [envelope]: { Id: "154", SyncToken: "0" } })
          )
          .mockResolvedValueOnce(deleted())
          .mockResolvedValueOnce(
            jsonResponse({ [envelope]: { Id: `17${run}`, SyncToken: "0" } })
          );
        const { provider } = makeProvider();

        const created = await create(provider, stable);

        expect(created.Id).toBe(`17${run}`);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(requestInit(1)?.method).toBe("GET");
        expect(requestUrl(1)).toContain("/154");
        replacementKeys.push(requestIds()[2] ?? null);
      }

      const [first, second] = replacementKeys;
      expect(first).toMatch(/^[a-f0-9]{40}$/);
      expect(first).not.toBe(toQboRequestId(stable));
      expect(first).not.toBe(toQboRequestId(attempt));
      expect(second).toBe(first);
    }
  );

  // Only Intuit's own "Object Not Found" says the record is gone; a read that
  // fails for any other reason must not make a second document.
});

describe("QboProvider refresh-on-401", () => {
  it("refreshes the token once via the Intuit bearer endpoint and replays the request", async () => {
    // 1st: API rejects the stale token
    fetchMock.mockResolvedValueOnce(jsonResponse({ Fault: {} }, 401));
    // 2nd: refresh_token grant succeeds
    fetchMock.mockResolvedValueOnce(tokenResponse("new-token", "new-refresh"));
    // 3rd: replayed API call succeeds
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        CompanyInfo: { Id: "1", CompanyName: "Sandbox Company_US_1" }
      })
    );

    const { provider, onTokenRefresh } = makeProvider();
    const companyInfo = await provider.getCompanyInfo();

    expect(companyInfo?.CompanyName).toBe("Sandbox Company_US_1");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // The refresh went to Intuit's bearer endpoint with Basic auth and the
    // refresh_token grant
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(TOKEN_URL);
    const tokenInit = requestInit(1);
    expect((tokenInit?.headers as Record<string, string>).Authorization).toBe(
      `Basic ${btoa("client-id:client-secret")}`
    );
    expect(String(tokenInit?.body)).toContain("grant_type=refresh_token");
    expect(String(tokenInit?.body)).toContain("refresh_token=stale-refresh");

    // The replay used the refreshed bearer token
    const retryInit = requestInit(2);
    expect((retryInit?.headers as Record<string, string>).Authorization).toBe(
      "Bearer new-token"
    );

    // The new credentials were persisted through the onTokenRefresh callback
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
    expect(onTokenRefresh.mock.calls[0]?.[0]).toMatchObject({
      type: "oauth2",
      accessToken: "new-token",
      refreshToken: "new-refresh"
    });
  });
});

describe("QBO fault parsing", () => {
  const duplicateNameFault = {
    Fault: {
      Error: [
        {
          Message: "Duplicate Name Exists Error",
          Detail:
            "The name supplied already exists. : Another customer, vendor or employee is already using this name.",
          code: "6240",
          element: "DisplayName"
        }
      ],
      type: "ValidationFault"
    },
    time: "2026-07-08T13:07:59.334-07:00"
  };

  it("extracts type, code, message and validation errors from a Fault body", () => {
    const details = extractQboErrorDetails(
      400,
      "Bad Request",
      duplicateNameFault
    );

    expect(details.providerErrorType).toBe("ValidationFault");
    expect(details.providerErrorCode).toBe("6240");
    expect(details.providerMessage).toContain("already exists");
    expect(details.validationErrors).toEqual([
      {
        field: "DisplayName",
        message:
          "The name supplied already exists. : Another customer, vendor or employee is already using this name."
      }
    ]);
  });
});

describe("QboProvider entity reads/writes", () => {
  it("throws a structured AccountingApiError carrying the Intuit fault code on write failure", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          Fault: {
            Error: [
              {
                Message: "Duplicate Name Exists Error",
                Detail: "The name supplied already exists.",
                code: "6240"
              }
            ],
            type: "ValidationFault"
          }
        },
        400
      )
    );

    const { provider } = makeProvider();

    let thrown: unknown;
    try {
      await provider.createCustomer(
        { DisplayName: "Acme" },
        buildQboRequestId("company-1", "customer", "customer-1")
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AccountingApiError);
    expect(isQboDuplicateNameError(thrown)).toBe(true);
  });
});

describe("QuickBooks chart of accounts", () => {
  // The Id is QuickBooks' internal key. Read as an account number it showed
  // beside the name and matched unrelated Carbon account numbers by code.
  // A sub-account's own name repeats under other parents; its full name not.
  it("gives an account without a number no code, and a sub-account its full name", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: {
          Account: [
            {
              Id: "84",
              Name: "Inventory Asset",
              AccountType: "Other Current Asset",
              Classification: "Asset"
            },
            {
              Id: "85",
              AcctNum: "1200",
              Name: "Accounts Receivable (A/R)",
              AccountType: "Accounts Receivable",
              Classification: "Asset"
            },
            {
              Id: "86",
              Name: "Gas",
              FullyQualifiedName: "Utilities:Gas",
              AccountType: "Expense",
              Classification: "Expense"
            }
          ]
        }
      })
    );
    const { provider } = makeProvider();

    await expect(provider.listChartOfAccounts()).resolves.toEqual([
      {
        id: "84",
        code: null,
        name: "Inventory Asset",
        accountType: "Other Current Asset",
        accountClass: "Asset"
      },
      {
        id: "85",
        code: "1200",
        name: "Accounts Receivable (A/R)",
        accountType: "Accounts Receivable",
        accountClass: "Asset"
      },
      {
        id: "86",
        code: null,
        name: "Utilities:Gas",
        accountType: "Expense",
        accountClass: "Expense"
      }
    ]);
  });
});

describe("listChanges (SupportsIncrementalPull)", () => {
  it("excludes Carbon-owned entities from the CDC sweep, ignoring provider-side changes to them", async () => {
    const { provider } = makeProvider();

    // QBO reports changes to a customer and an invoice — but Carbon owns those
    // (buildQboSyncConfig forces customer/vendor/item/invoice/bill push-only),
    // so the sweep must neither request nor ingest them.
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        CDCResponse: [
          {
            QueryResponse: [
              {
                Customer: [
                  {
                    Id: "63",
                    MetaData: { LastUpdatedTime: "2026-07-08T13:07:59-07:00" }
                  }
                ],
                Invoice: [{ Id: "7", status: "Deleted", MetaData: {} }]
              }
            ]
          }
        ]
      })
    );

    const result = await provider.listChanges({
      since: "2026-07-08T00:00:00.000Z"
    });

    // Only the accounting-owned payment entities are swept; the Carbon-owned
    // master/document entities are absent from the request…
    const cdcUrl = decodeURIComponent(fetchMock.mock.calls[0]?.[0] as string);
    expect(cdcUrl).toContain("entities=Payment,BillPayment");
    expect(cdcUrl).not.toContain("Customer");
    expect(cdcUrl).not.toContain("Invoice");

    // …and because they aren't requested, changeDataCapture ignores them:
    // provider-side edits to Carbon-owned records never flow back.
    expect(result.changes).toEqual([]);
  });
});

describe("buildQboSyncConfig", () => {
  // Inbound payment pull must work as soon as the integration connects.
  it("forces payment on as two-way and accounting-owned whatever the stored config says", () => {
    const stored = structuredClone(DEFAULT_SYNC_CONFIG);
    stored.entities.payment = {
      enabled: false,
      direction: "push-to-accounting",
      owner: "carbon"
    };
    expect(buildQboSyncConfig(stored).entities.payment).toEqual({
      enabled: true,
      direction: "two-way",
      owner: "accounting"
    });
  });

  it.each(["customer", "vendor", "item", "invoice", "bill"] as const)(
    "forces `%s` to push-only + owner carbon regardless of the stored config",
    (entityType) => {
      const stored = structuredClone(DEFAULT_SYNC_CONFIG);
      stored.entities[entityType] = {
        enabled: true,
        direction: "two-way",
        owner: "accounting"
      };

      expect(buildQboSyncConfig(stored).entities[entityType]).toEqual({
        enabled: true,
        direction: "push-to-accounting",
        owner: "carbon"
      });
    }
  );
});
