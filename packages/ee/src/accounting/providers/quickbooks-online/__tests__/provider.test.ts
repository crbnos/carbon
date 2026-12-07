// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteCreateKey } from "../../../core/create-key";
import { DEFAULT_SYNC_CONFIG } from "../../../core/models";
import type { ProviderCredentials } from "../../../core/types";
import { AccountingApiError } from "../../../core/utils";
import { jsonResponse } from "../../provider-test-fixture";
import { Qbo } from "../models";
import {
  buildQboRequestId,
  buildQboSyncConfig,
  extractQboErrorDetails,
  isQboDuplicateNameError,
  isQboStaleObjectError,
  QBO_FAULT_CODES,
  type QboEnvironment,
  QboProvider,
  qboLedgerProfile,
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

describe("QboProvider base URL", () => {
  it("sends the caller's stable requestid on charge creates", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Purchase: { Id: "purchase-1", SyncToken: "0" } })
    );
    const { provider } = makeProvider();
    const key = buildQboRequestId("company-1", "charge", "charge-1");
    await provider.createPurchase(
      { PaymentType: "CreditCard", AccountRef: { value: "card" }, Line: [] },
      key
    );
    expect(requestUrl(0)).toContain(`requestid=${toQboRequestId(key)}`);
  });

  it("deletes a purchase with its current SyncToken and validates the deletion response", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Purchase: { Id: "purchase-1", SyncToken: "7" } })
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Purchase: { Id: "purchase-1", status: "Deleted" } })
    );
    const { provider } = makeProvider();
    await provider.deletePurchase("purchase-1");
    expect(requestUrl(1)).toContain("/purchase?operation=delete");
    expect(JSON.parse(String(requestInit(1)?.body))).toEqual({
      Id: "purchase-1",
      SyncToken: "7"
    });
  });

  it.each([404, 503])(
    "does not treat an unreadable purchase (%s) as a successful delete",
    async (status) => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(
          { Fault: { Error: [{ code: "10000", Message: "Unavailable" }] } },
          status
        )
      );
      const { provider } = makeProvider();
      await expect(provider.deletePurchase("purchase-1")).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it("targets the production host by default, under /v3/company/{realmId} with the pinned minorversion", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ QueryResponse: { Account: [] } })
    );

    const { provider } = makeProvider();
    await provider.query<Qbo.Account>("Account");

    expect(requestUrl(0)).toContain(
      `https://quickbooks.api.intuit.com/v3/company/${REALM_ID}/query`
    );
    expect(requestUrl(0)).toContain("minorversion=75");
  });

  it("targets the sandbox host when environment is sandbox", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ QueryResponse: { Account: [] } })
    );

    const { provider } = makeProvider("sandbox");
    await provider.query<Qbo.Account>("Account");

    expect(requestUrl(0)).toContain(
      `https://sandbox-quickbooks.api.intuit.com/v3/company/${REALM_ID}/query`
    );
  });
});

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
  const validationFault = () =>
    jsonResponse(
      {
        Fault: {
          Error: [{ Message: "Invalid Reference Id", code: "2500" }],
          type: "ValidationFault"
        }
      },
      400
    );

  // The create reached QuickBooks under the stable key before the customer
  // was renamed: Intuit answers with that customer as it was sent, and the
  // rename is written over it instead of creating a second customer.
  it("writes this attempt's payload over the customer an earlier attempt created", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          Customer: { Id: "1", SyncToken: "0", DisplayName: "Before" }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          Customer: { Id: "1", SyncToken: "0", DisplayName: "Before" }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          Customer: { Id: "1", SyncToken: "1", DisplayName: "After" }
        })
      );
    const { provider } = makeProvider();

    const customer = await provider.createCustomer(
      { DisplayName: "After" } as never,
      stable,
      { attemptKey: attempt, refresh: true }
    );

    expect(customer).toMatchObject({ Id: "1", DisplayName: "After" });
    expect(requestIds()).toEqual([toQboRequestId(stable), null, null]);
    expect(requestInit(1)?.method).toBe("GET");
    expect(JSON.parse(String(requestInit(2)?.body))).toEqual({
      DisplayName: "After",
      Id: "1",
      SyncToken: "0",
      sparse: true
    });
  });

  // QuickBooks changes a record right after a create (automated sales tax
  // recalculates), so the replayed SyncToken is stale: the update sends the
  // token read back, or every Retry fails with a Stale Object fault.
  it("updates the record an earlier attempt created with the SyncToken it reads back, not the replayed one", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ Invoice: { Id: "148", SyncToken: "0" } })
      )
      .mockResolvedValueOnce(
        jsonResponse({ Invoice: { Id: "148", SyncToken: "1" } })
      )
      .mockResolvedValueOnce(
        jsonResponse({ Invoice: { Id: "148", SyncToken: "2" } })
      );
    const { provider } = makeProvider();

    await provider.createInvoice(
      { DocNumber: "AR000016" } as never,
      buildQboRequestId("company-1", "invoice", "inv-16"),
      { attemptKey: attempt, refresh: true }
    );

    expect(JSON.parse(String(requestInit(2)?.body))).toEqual({
      DocNumber: "AR000016",
      Id: "148",
      SyncToken: "1",
      sparse: true
    });
  });

  // A refused create made nothing, and Intuit may answer the stable key with
  // that refusal again: this attempt sends its own key.
  it("creates under this attempt's key when the stable key is answered with a validation fault", async () => {
    fetchMock.mockResolvedValueOnce(validationFault()).mockResolvedValueOnce(
      jsonResponse({
        Customer: { Id: "2", SyncToken: "0", DisplayName: "After" }
      })
    );
    const { provider } = makeProvider();

    const customer = await provider.createCustomer(
      { DisplayName: "After" } as never,
      stable,
      { attemptKey: attempt, refresh: true }
    );

    expect(customer.Id).toBe("2");
    expect(requestIds()).toEqual([
      toQboRequestId(stable),
      toQboRequestId(attempt)
    ]);
  });

  // Live: two invoices for one new customer a second apart; the second
  // create of the customer was answered 425 and the invoice stayed Failed.
  it("waits and replays a create whose requestid is still in flight", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({}, 425))
        .mockResolvedValueOnce(
          jsonResponse({
            Customer: { Id: "59", SyncToken: "0", DisplayName: "NovaSat" }
          })
        );
      const { provider } = makeProvider();

      const created = provider.createCustomer(
        { DisplayName: "NovaSat" } as never,
        stable
      );
      await vi.advanceTimersByTimeAsync(1000);

      await expect(created).resolves.toMatchObject({ Id: "59" });
      expect(requestIds()).toEqual([
        toQboRequestId(stable),
        toQboRequestId(stable)
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // QuickBooks answers a create in closed books with 6200 and an update with
  // 6210. Either is a person's fix (reopen the period), so it parks instead
  // of failing with Intuit's text. A retry asks again under its own key: the
  // stable key may replay the refusal after the books reopen.
  it.each(["6200", "6210"])(
    "parks a write refused by closed books (fault %s) as PERIOD_LOCKED",
    async (code) => {
      fetchMock.mockImplementation(async () =>
        jsonResponse(
          {
            Fault: {
              Error: [{ Message: "Account Period Closed", code }],
              type: "ValidationFault"
            }
          },
          400
        )
      );
      const { provider } = makeProvider();

      const create = provider.createInvoice(
        { DocNumber: "AR000031", TxnDate: "2026-12-06" } as never,
        buildQboRequestId("company-1", "invoice", "inv-1"),
        { attemptKey: attempt, refresh: true }
      );

      await expect(create).rejects.toMatchObject({
        failure: {
          errorCode: "PERIOD_LOCKED",
          warning: true,
          metadata: { txnDate: "2026-12-06", qboFaultCode: code }
        }
      });
      expect(requestIds()).toEqual([
        toQboRequestId(buildQboRequestId("company-1", "invoice", "inv-1")),
        toQboRequestId(attempt)
      ]);
    }
  );

  // A server failure may have created the customer: a second key would make
  // a second one.
  it("does not create under another key after a failure that may have landed", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ Fault: {} }, 500));
    const { provider } = makeProvider();

    await expect(
      provider.createCustomer({ DisplayName: "After" } as never, stable, {
        attemptKey: attempt,
        refresh: true
      })
    ).rejects.toThrow();
    expect(new Set(requestIds())).toEqual(new Set([toQboRequestId(stable)]));
  });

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
  it("does not create again when the read-back fails for another reason", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ JournalEntry: { Id: "154", SyncToken: "0" } })
      )
      .mockResolvedValueOnce(jsonResponse({ Fault: {} }, 503));
    const { provider } = makeProvider();

    await expect(
      provider.createJournalEntry({ DocNumber: "JE1" } as never, stable, {
        attemptKey: attempt,
        refresh: false
      })
    ).rejects.toThrow();
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(1);
  });

  it("sends one create and no update on a first attempt", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        Customer: { Id: "1", SyncToken: "0", DisplayName: "Before" }
      })
    );
    const { provider } = makeProvider();

    await provider.createCustomer({ DisplayName: "Before" } as never, stable);

    expect(requestIds()).toEqual([toQboRequestId(stable)]);
  });
});

describe("QboProvider removes what Carbon voided", () => {
  const read = (envelope: string, syncToken: string) =>
    jsonResponse({ [envelope]: { Id: "160", SyncToken: syncToken } });

  it.each([
    {
      resource: "invoice" as const,
      envelope: "Invoice",
      path: "/invoice?operation=void",
      body: { Id: "160", SyncToken: "3" }
    },
    {
      resource: "creditmemo" as const,
      envelope: "CreditMemo",
      path: "/creditmemo?operation=delete",
      body: { Id: "160", SyncToken: "3" }
    },
    {
      resource: "payment" as const,
      envelope: "Payment",
      path: "/payment?operation=update&include=void",
      body: { Id: "160", SyncToken: "3", sparse: true }
    }
  ])(
    "sends $resource's removal with the SyncToken it reads",
    async ({ resource, envelope, path, body }) => {
      fetchMock
        .mockResolvedValueOnce(read(envelope, "3"))
        .mockResolvedValueOnce(read(envelope, "4"));
      const { provider } = makeProvider();

      await provider.removeTransaction(resource, "160");

      expect(requestUrl(1)).toContain(path);
      expect(JSON.parse(String(requestInit(1)?.body))).toEqual(body);
    }
  );

  it("is done when QuickBooks no longer has the record", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          Fault: {
            Error: [{ Message: "Object Not Found", code: "610" }],
            type: "ValidationFault"
          }
        },
        400
      )
    );
    const { provider } = makeProvider();

    await provider.removeTransaction("invoice", "160");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws QuickBooks' refusal so the void is never silent", async () => {
    fetchMock.mockResolvedValueOnce(read("Invoice", "3")).mockResolvedValueOnce(
      jsonResponse(
        {
          Fault: {
            Error: [
              { Message: "Transaction has a linked payment", code: "6540" }
            ],
            type: "ValidationFault"
          }
        },
        400
      )
    );
    const { provider } = makeProvider();

    await expect(provider.removeTransaction("invoice", "160")).rejects.toThrow(
      AccountingApiError
    );
  });
});

describe("QuickBooks ledger profile", () => {
  const checkedAt = "2026-12-07T08:00:00.000Z";

  // The three sandbox shapes seen live: classic US, US with Automated Sales
  // Tax and multicurrency on, UK with VAT.
  it.each([
    {
      ledger: "a US company on classic sales tax",
      preferences: {
        CurrencyPrefs: {
          MultiCurrencyEnabled: false,
          HomeCurrency: { value: "USD" }
        },
        TaxPrefs: { UsingSalesTax: true, TaxGroupCodeRef: { value: "2" } }
      },
      profile: {
        homeCurrency: "USD",
        multiCurrency: false,
        salesTax: "classic"
      }
    },
    {
      ledger: "a US company on Automated Sales Tax with multicurrency on",
      preferences: {
        CurrencyPrefs: {
          MultiCurrencyEnabled: true,
          HomeCurrency: { value: "USD" }
        },
        TaxPrefs: { UsingSalesTax: true, PartnerTaxEnabled: true }
      },
      profile: {
        homeCurrency: "USD",
        multiCurrency: true,
        salesTax: "automated"
      }
    },
    {
      ledger: "a UK company",
      preferences: {
        CurrencyPrefs: {
          MultiCurrencyEnabled: true,
          HomeCurrency: { value: "GBP" }
        },
        TaxPrefs: { UsingSalesTax: true }
      },
      profile: { homeCurrency: "GBP", multiCurrency: true, salesTax: "classic" }
    }
  ])("reads $ledger", ({ preferences, profile }) => {
    expect(qboLedgerProfile(preferences as never, checkedAt)).toEqual({
      ...profile,
      checkedAt
    });
  });

  it("reads Preferences once per provider, and reports an unreadable one as unknown", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ Fault: {} }, 500));
    const { provider } = makeProvider();

    expect(await provider.getLedgerProfile()).toBeNull();
    expect(await provider.getLedgerProfile()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A dropped connection on the Preferences read rejected the kept promise,
  // so every push in the run that asked for the profile failed.
  it("reports a Preferences read that throws as unknown", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const { provider } = makeProvider();

    await expect(provider.getLedgerProfile()).resolves.toBeNull();
  });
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

  it("retries at most once — a second 401 is returned, not refreshed again", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ Fault: {} }, 401));
    fetchMock.mockResolvedValueOnce(tokenResponse("new-token", "new-refresh"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ Fault: {} }, 401));

    const { provider, onTokenRefresh } = makeProvider();
    const response = await provider.request("GET", `/companyinfo/${REALM_ID}`);

    expect(response.error).toBe(true);
    expect(response.code).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("QboProvider query pagination", () => {
  it("pages with STARTPOSITION/MAXRESULTS until a short page", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: { Customer: [{ Id: "1" }, { Id: "2" }] }
      })
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ QueryResponse: { Customer: [{ Id: "3" }] } })
    );

    const { provider } = makeProvider();
    const customers = await provider.query<{ Id: string }>(
      "Customer",
      "Active = true",
      1,
      2
    );

    expect(customers.map((customer) => customer.Id)).toEqual(["1", "2", "3"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestUrl(0)).toContain(
      "SELECT * FROM Customer WHERE Active = true STARTPOSITION 1 MAXRESULTS 2"
    );
    expect(requestUrl(1)).toContain("STARTPOSITION 3 MAXRESULTS 2");
  });

  it("caps MAXRESULTS at 1000 and handles a QueryResponse without the entity key", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ QueryResponse: {} }));

    const { provider } = makeProvider();
    const items = await provider.query<Qbo.Item>("Item", undefined, 1, 5000);

    expect(items).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestUrl(0)).toContain("MAXRESULTS 1000");
  });

  it("throws a structured AccountingApiError when the query fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Fault: { type: "ValidationFault" } }, 400)
    );

    const { provider } = makeProvider();

    await expect(provider.query("Customer")).rejects.toThrow(
      /query Customer failed/
    );
  });
});

describe("Qbo models", () => {
  it("parses a journal entry with Debit/Credit posting types", () => {
    const journal = Qbo.JournalEntrySchema.parse({
      Id: "147",
      SyncToken: "0",
      DocNumber: "JE000042",
      TxnDate: "2026-07-01",
      PrivateNote: "Carbon je_123",
      Line: [
        {
          Description: "Inventory",
          Amount: 150,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Debit",
            AccountRef: { value: "82", name: "Inventory Asset" }
          }
        },
        {
          Amount: 150,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Credit",
            AccountRef: { value: "90" }
          }
        }
      ]
    });

    expect(
      journal.Line.map((line) => line.JournalEntryLineDetail.PostingType)
    ).toEqual(["Debit", "Credit"]);

    expect(() =>
      Qbo.JournalEntryLineSchema.parse({
        Amount: 150,
        DetailType: "JournalEntryLineDetail",
        JournalEntryLineDetail: {
          PostingType: "DEBIT",
          AccountRef: { value: "82" }
        }
      })
    ).toThrow();
  });

  it("parses an account with an optional AcctNum", () => {
    const account = Qbo.AccountSchema.parse({
      Id: "82",
      Name: "Inventory Asset",
      AccountType: "Other Current Asset",
      Classification: "Asset",
      Active: true
    });

    expect(account.AcctNum).toBeUndefined();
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

  it("classifies duplicate-name and stale-object faults by Intuit code", () => {
    const duplicate = new AccountingApiError(
      "quickbooks",
      "create customer",
      extractQboErrorDetails(400, "Bad Request", duplicateNameFault)
    );
    expect(isQboDuplicateNameError(duplicate)).toBe(true);
    expect(isQboStaleObjectError(duplicate)).toBe(false);

    const stale = new AccountingApiError(
      "quickbooks",
      "update customer",
      extractQboErrorDetails(400, "Bad Request", {
        Fault: {
          Error: [
            {
              Message: "Stale Object Error",
              Detail: "Stale Object Error : You and another user...",
              code: QBO_FAULT_CODES.STALE_OBJECT
            }
          ],
          type: "ValidationFault"
        }
      })
    );
    expect(isQboStaleObjectError(stale)).toBe(true);
    expect(isQboDuplicateNameError(stale)).toBe(false);

    expect(isQboDuplicateNameError(new Error("boom"))).toBe(false);
  });
});

describe("QboProvider chart of accounts", () => {
  it("queries active accounts and normalizes to { id, code, name } with code = AcctNum ?? Id", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: {
          Account: [
            {
              Id: "82",
              Name: "Inventory Asset",
              AcctNum: "1400",
              AccountType: "Other Current Asset",
              Active: true
            },
            {
              Id: "90",
              Name: "Accrued Liabilities",
              AccountType: "Other Current Liability",
              Active: true
            }
          ]
        }
      })
    );

    const { provider } = makeProvider();
    const accounts = await provider.listChartOfAccounts();

    expect(requestUrl(0)).toContain(
      "SELECT * FROM Account WHERE Active = true"
    );
    expect(accounts).toEqual([
      { id: "82", code: "1400", name: "Inventory Asset" },
      { id: "90", code: "90", name: "Accrued Liabilities" }
    ]);
  });

  it("returns [] instead of throwing when the query fails (Xero-parity contract)", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Fault: { type: "ValidationFault" } }, 400)
    );

    const { provider } = makeProvider();
    await expect(provider.listChartOfAccounts()).resolves.toEqual([]);
  });
});

describe("QboProvider entity reads/writes", () => {
  it("creates a customer via POST /customer and unwraps the envelope", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        Customer: { Id: "42", SyncToken: "0", DisplayName: "Acme" }
      })
    );

    const { provider } = makeProvider();
    const created = await provider.createCustomer(
      { DisplayName: "Acme", Active: true },
      buildQboRequestId("company-1", "customer", "customer-1")
    );

    expect(created.Id).toBe("42");
    expect(requestUrl(0)).toContain(`/v3/company/${REALM_ID}/customer`);
    const body = JSON.parse(String(requestInit(0)?.body));
    expect(body).toEqual({ DisplayName: "Acme", Active: true });
  });

  it("sends updates sparse with the echoed Id + SyncToken", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        Customer: { Id: "42", SyncToken: "1", DisplayName: "Acme Ltd" }
      })
    );

    const { provider } = makeProvider();
    await provider.updateCustomer({
      Id: "42",
      SyncToken: "0",
      DisplayName: "Acme Ltd",
      Active: true
    });

    const body = JSON.parse(String(requestInit(0)?.body));
    expect(body).toEqual({
      Id: "42",
      SyncToken: "0",
      DisplayName: "Acme Ltd",
      Active: true,
      sparse: true
    });
  });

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

  it("returns null from getCustomer when the read fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Fault: { type: "ValidationFault" } }, 404)
    );

    const { provider } = makeProvider();
    await expect(provider.getCustomer("missing")).resolves.toBeNull();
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

  it("preserves the per-company `enabled` flag while forcing ownership", () => {
    const stored = structuredClone(DEFAULT_SYNC_CONFIG);
    stored.entities.bill = {
      enabled: false,
      direction: "two-way",
      owner: "accounting"
    };

    expect(buildQboSyncConfig(stored).entities.bill).toEqual({
      enabled: false,
      direction: "push-to-accounting",
      owner: "carbon"
    });
  });

  it("passes an unforced entity through unchanged", () => {
    const applied = buildQboSyncConfig(structuredClone(DEFAULT_SYNC_CONFIG));
    expect(applied.entities.purchaseOrder).toEqual(
      DEFAULT_SYNC_CONFIG.entities.purchaseOrder
    );
  });
});

describe("QboProvider counterpart candidates", () => {
  it("queries the kind's entity by DisplayName and maps the rows", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: {
          Vendor: [
            { Id: "42", DisplayName: "Acme Tooling" },
            // No Id — nothing to link to, so not a candidate.
            { DisplayName: "Acme Tooling" }
          ]
        }
      })
    );

    const { provider } = makeProvider();
    const candidates = await provider.findRemoteCandidates("vendor", {
      name: "Acme Tooling"
    });

    expect(requestUrl(0)).toContain(
      "SELECT * FROM Vendor WHERE DisplayName = 'Acme Tooling'"
    );
    expect(candidates).toEqual([{ remoteId: "42", name: "Acme Tooling" }]);
  });

  it("escapes single quotes in the WHERE clause", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ QueryResponse: {} }));

    const { provider } = makeProvider();
    await provider.findRemoteCandidates("customer", {
      name: "O'Brien Metals"
    });

    expect(requestUrl(0)).toContain(
      "SELECT * FROM Customer WHERE DisplayName = 'O\\'Brien Metals'"
    );
  });

  it("does not call QBO without a name, or for an unsupported kind", async () => {
    const { provider } = makeProvider();

    expect(await provider.findRemoteCandidates("vendor", { name: "" })).toEqual(
      []
    );
    expect(
      await provider.findRemoteCandidates("item", { name: "Widget" })
    ).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("QboProvider master-data enumeration", () => {
  it("selects the kind's entity unfiltered and returns its ids", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        QueryResponse: {
          Vendor: [{ Id: "1", DisplayName: "A" }, { DisplayName: "no id" }]
        }
      })
    );

    const { provider } = makeProvider();
    const ids = await provider.listRemoteEntityIds("vendor");

    expect(requestUrl(0)).toContain("SELECT * FROM Vendor");
    expect(requestUrl(0)).not.toContain("WHERE");
    expect(ids).toEqual(["1"]);
  });

  it("returns nothing, without calling QBO, for a kind it cannot enumerate", async () => {
    const { provider } = makeProvider();

    expect(await provider.listRemoteEntityIds("item")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
