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
  it("throws a create that failed for any reason but a validation fault, without a second key", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ Fault: {} }, 503));
    const { provider } = makeProvider();

    await expect(
      provider.createCustomer({ DisplayName: "After" } as never, stable, {
        attemptKey: attempt,
        refresh: true
      })
    ).rejects.toMatchObject({ details: { statusCode: 503 } });
    expect(requestIds()).toEqual([toQboRequestId(stable)]);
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
  it("throws when the record an earlier attempt made cannot be read back, without creating another", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ Bill: { Id: "154", SyncToken: "0" } })
      )
      .mockResolvedValueOnce(jsonResponse({ Fault: {} }, 503));
    const { provider } = makeProvider();

    await expect(
      provider.createBill({ DocNumber: "AP1" } as never, stable, {
        attemptKey: attempt,
        refresh: true
      })
    ).rejects.toMatchObject({ details: { statusCode: 503 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // The replacement's answer can be a replay too: someone deleted the
  // replacement as well, on an earlier attempt.
  it("creates again when the replacement an earlier attempt made was deleted too", async () => {
    const madeEarlier = { CreateTime: "2026-01-05T10:00:00-08:00" };
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ Bill: { Id: "154", SyncToken: "0" } })
      )
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(
        jsonResponse({
          Bill: { Id: "171", SyncToken: "0", MetaData: madeEarlier }
        })
      )
      .mockResolvedValueOnce(deleted())
      .mockResolvedValueOnce(
        jsonResponse({ Bill: { Id: "172", SyncToken: "0" } })
      );
    const { provider } = makeProvider();

    const created = await provider.createBill(
      { DocNumber: "AP1" } as never,
      stable,
      { attemptKey: attempt, refresh: false }
    );

    expect(created.Id).toBe("172");
    expect(requestUrl(3)).toContain("/bill/171");
    const keys = requestIds().filter((key) => key !== null);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });
});

// A dimension value is created by name, and QuickBooks refuses a name it
// already has with a bare "Validation failed".
describe("QboProvider creating a Class or Location QuickBooks already has", () => {
  const key = buildQboRequestId("company-1", "department", "Plant 1");
  const create = (provider: QboProvider) =>
    provider.createDepartment({ Name: "Plant 1" } as never, key, (deletedId) =>
      buildQboRequestId("company-1", "department", `replacing:${deletedId}`)
    );
  const refused = () =>
    jsonResponse({ Fault: { Error: [{ Message: "Validation failed" }] } }, 400);
  const found = (...Department: object[]) =>
    jsonResponse({ QueryResponse: { Department } });
  const readBack = (Department: object) => jsonResponse({ Department });

  it("uses the active one of that name", async () => {
    const plant = {
      Id: "8",
      Name: "Plant 1",
      FullyQualifiedName: "Plant 1",
      Active: true
    };
    fetchMock
      .mockResolvedValueOnce(refused())
      .mockResolvedValueOnce(
        found({ ...plant, Id: "7", FullyQualifiedName: "East:Plant 1" }, plant)
      )
      .mockResolvedValueOnce(readBack(plant));
    const { provider } = makeProvider();

    await expect(create(provider)).resolves.toMatchObject({ Id: "8" });
    expect(requestUrl(1).replace(/\+/g, " ")).toContain(
      "Name = 'Plant 1' AND Active IN (true, false)"
    );
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")
    ).toHaveLength(1);
  });

  it.each([
    {
      which: "inactive",
      match: { Id: "8", Name: "Plant 1", Active: false },
      names: /the Location "Plant 1", and it is inactive/
    },
    {
      which: "under another Location",
      match: {
        Id: "7",
        Name: "Plant 1",
        FullyQualifiedName: "East:Plant 1",
        Active: true
      },
      names: /the Location "East:Plant 1" under another Location/
    }
  ])(
    "names the one it cannot use because it is $which",
    async ({ match, names }) => {
      fetchMock
        .mockResolvedValueOnce(refused())
        .mockResolvedValueOnce(found(match));
      const { provider } = makeProvider();

      await expect(create(provider)).rejects.toMatchObject({
        failure: {
          errorCode: "NAME_EXISTS",
          warning: true,
          message: expect.stringMatching(names)
        }
      });
    }
  );

  it("passes on a refusal that no existing name explains", async () => {
    fetchMock.mockResolvedValueOnce(refused()).mockResolvedValueOnce(found());
    const { provider } = makeProvider();

    await expect(create(provider)).rejects.toBeInstanceOf(AccountingApiError);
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

  // A void in closed books parked with advice to remove an applied payment.
  it.each(["6200", "6210"])(
    "parks a removal refused by closed books (fault %s) as PERIOD_LOCKED",
    async (code) => {
      fetchMock
        .mockResolvedValueOnce(read("CreditMemo", "3"))
        .mockResolvedValueOnce(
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

      await expect(
        provider.removeTransaction("creditmemo", "160")
      ).rejects.toMatchObject({
        failure: {
          errorCode: "PERIOD_LOCKED",
          warning: true,
          metadata: { qboFaultCode: code }
        }
      });
    }
  );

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
        TaxPrefs: { UsingSalesTax: true, TaxGroupCodeRef: { value: "2" } },
        ProductAndServicesPrefs: { ForSales: true, QuantityOnHand: false }
      },
      profile: {
        homeCurrency: "USD",
        multiCurrency: false,
        salesTax: "classic",
        tracksInventory: false
      }
    },
    {
      ledger: "a US company on Automated Sales Tax with multicurrency on",
      preferences: {
        CurrencyPrefs: {
          MultiCurrencyEnabled: true,
          HomeCurrency: { value: "USD" }
        },
        TaxPrefs: { UsingSalesTax: true, PartnerTaxEnabled: true },
        ProductAndServicesPrefs: { ForSales: true, QuantityOnHand: true }
      },
      profile: {
        homeCurrency: "USD",
        multiCurrency: true,
        salesTax: "automated",
        tracksInventory: true
      }
    },
    {
      ledger: "a UK company whose inventory preference is not a switch",
      preferences: {
        CurrencyPrefs: {
          MultiCurrencyEnabled: true,
          HomeCurrency: { value: "GBP" }
        },
        TaxPrefs: { UsingSalesTax: true },
        ProductAndServicesPrefs: { QuantityOnHand: "yes" }
      },
      profile: {
        homeCurrency: "GBP",
        multiCurrency: true,
        salesTax: "classic",
        tracksInventory: null
      }
    }
  ])("reads $ledger", ({ preferences, profile }) => {
    const parsed = Qbo.PreferencesSchema.parse(preferences);
    expect(qboLedgerProfile(parsed, checkedAt)).toEqual({
      ...profile,
      checkedAt
    });
  });

  it("reads Preferences once per provider", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        Preferences: {
          CurrencyPrefs: {
            MultiCurrencyEnabled: false,
            HomeCurrency: { value: "USD" }
          }
        }
      })
    );
    const { provider } = makeProvider();

    await provider.getLedgerProfile();
    const profile = await provider.getLedgerProfile();

    expect(profile).toMatchObject({
      homeCurrency: "USD",
      multiCurrency: false
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A kept failure let every currency check of the run through on one
  // transient error.
  it("reports an unreadable Preferences as unknown and reads it again on the next ask", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ Fault: {} }, 500));
    const { provider } = makeProvider();

    expect(await provider.getLedgerProfile()).toBeNull();
    expect(await provider.getLedgerProfile()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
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

  it("says a repeated refusal once, and keeps each different one", () => {
    const fault = (...messages: [string, ...string[]]) =>
      new AccountingApiError("quickbooks", "create bill", {
        statusCode: 400,
        statusText: "Bad Request",
        providerMessage: messages[0],
        validationErrors: messages.map((message) => ({ message }))
      }).message;

    expect(fault("VendorRef is missing")).toBe(
      "[quickbooks] create bill failed: 400 Bad Request - VendorRef is missing"
    );
    expect(
      fault("VendorRef is missing", "Line is empty", "Line is empty")
    ).toBe(
      "[quickbooks] create bill failed: 400 Bad Request - VendorRef is missing - Line is empty"
    );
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

  it("reads a record QuickBooks no longer has as missing", async () => {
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

    await expect(provider.getBill("88")).resolves.toBeNull();
  });

  // Read as missing, a server error parked a bill as "not in QuickBooks
  // Online yet" and voided a recorded payment on pull.
  it("throws a read QuickBooks failed to answer instead of reading the record as missing", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ Fault: {} }, 503));
    const { provider } = makeProvider();

    await expect(provider.getBill("88")).rejects.toMatchObject({
      details: { statusCode: 503 }
    });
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
