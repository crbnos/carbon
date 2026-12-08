// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountMappingRows,
  type FakeDatabase,
  fakeDatabase
} from "../core/fake-database-test-fixture";
import { SyncFactory } from "../core/sync";
// The barrels register each provider's payment syncer.
import "./index";
import {
  jsonResponse,
  qboProvider,
  rilletProvider,
  xeroProvider
} from "./provider-test-fixture";

// What each provider is sent for a Carbon-born payment. What is pushed at all
// is planPaymentPush (core/payment-syncer.test.ts); voids, retries and tenant
// scope are covered against Postgres by
// tests/integration/integrations/accounting-sync/payment-sync.ee.test.ts.

type Row = Record<string, unknown>;

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url) => {
    if (String(url).endsWith("/Accounts"))
      return jsonResponse({
        Accounts: [
          { Code: "1000", Type: "BANK", Status: "ACTIVE" },
          { Code: "6000", Type: "EXPENSE", Status: "ACTIVE" }
        ]
      });
    return jsonResponse({
      id: "remote-pay",
      status: "SUCCESSFUL",
      Payment: { Id: "remote-pay" },
      BillPayment: { Id: "remote-pay" },
      Payments: [{ PaymentID: "remote-pay" }]
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The writes sent, as [method, path, body]. */
const writes = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method !== "GET")
    .map(([url, init]) => [
      init?.method,
      new URL(String(url)).pathname,
      JSON.parse(String(init?.body))
    ]);

const targets = {
  invoice: { targetSalesInvoiceId: "doc-1" },
  bill: { targetPurchaseInvoiceId: "doc-1" },
  reimbursement: { targetReimbursementId: "doc-1" }
};
type Target = keyof typeof targets;

function setup(
  provider: keyof typeof providers,
  target: Target = "bill",
  overrides: {
    enabled?: boolean;
    payment?: Row;
    settlement?: Row;
    metadata?: Row;
    /** Entity types whose mapping is missing. */
    unmapped?: string[];
    accountCode?: string;
    currencies?: Row[];
    documentMetadata?: Row;
  } = {}
) {
  const own = { integration: provider, companyId: "company-1" };
  const db = fakeDatabase({
    company: [{ id: "company-1", companyGroupId: "group-1" }],
    currency: overrides.currencies ?? [
      { code: "USD", companyGroupId: "group-1", decimalPlaces: 2 }
    ],
    companyIntegration: overrides.metadata
      ? [
          {
            id: provider,
            companyId: "company-1",
            metadata: overrides.metadata
          }
        ]
      : [],
    payment: [
      {
        id: "pay_1",
        companyId: "company-1",
        status: "Posted",
        paymentType: target === "invoice" ? "Receipt" : "Disbursement",
        bankAccount: "bank-1",
        currencyCode: "USD",
        exchangeRate: 1,
        totalAmount: 100,
        paymentDate: "2026-08-01",
        postingDate: "2026-08-07",
        reference: "PAY-1",
        ...overrides.payment
      }
    ],
    invoiceSettlement: [
      {
        paymentId: "pay_1",
        companyId: "company-1",
        targetSalesInvoiceId: null,
        targetPurchaseInvoiceId: null,
        targetReimbursementId: null,
        ...targets[target],
        appliedAmount: 100,
        sourceAmount: 100,
        sourcePaymentId: null,
        targetExchangeRate: 1,
        fxGainLossAmount: 0,
        discountAmount: 0,
        writeOffAmount: 0,
        ...overrides.settlement
      }
    ],
    salesInvoice: [{ id: "doc-1", companyId: "company-1", customerId: "cust" }],
    purchaseInvoice: [
      { id: "doc-1", companyId: "company-1", supplierId: "supp" }
    ],
    reimbursement: [{ id: "doc-1", companyId: "company-1", employeeId: "emp" }],
    externalIntegrationMapping: [
      ...accountMappingRows(
        { "bank-1": overrides.accountCode ?? "1000" },
        provider
      ),
      {
        ...own,
        entityType: target,
        entityId: "doc-1",
        externalId: "remote-doc",
        metadata: overrides.documentMetadata ?? null
      },
      ...[
        ["customer", "cust"],
        ["vendor", "supp"],
        ["employeeVendor", "emp"]
      ].map(([entityType, entityId]) => ({
        ...own,
        entityType,
        entityId,
        externalId: `remote-${entityId}`,
        metadata: null
      }))
    ].filter((row) => !overrides.unmapped?.includes(row.entityType as string))
  });
  const syncer = SyncFactory.getSyncer({
    database: db.database,
    companyId: "company-1",
    provider: providers[provider](),
    config: {
      enabled: overrides.enabled ?? true,
      direction: "two-way",
      owner: "accounting"
    },
    entityType: "payment"
  });
  return {
    db,
    syncer,
    push: () => syncer.pushToAccounting("pay_1"),
    mapping: () =>
      db
        .rows("externalIntegrationMapping")
        .filter((row) => row.entityType === "payment")
        .map(({ entityId, externalId, metadata }) => ({
          entityId,
          externalId,
          metadata
        }))
  };
}

/** A 50.83 payment in full of a 50.8333 base balance: it applies 50.8333 and
 *  keeps the 0.0033 rounding gap as FX. */
const residualPayment = {
  payment: { totalAmount: 50.83 },
  settlement: {
    appliedAmount: 50.8333,
    sourceAmount: 50.83,
    fxGainLossAmount: 0.0033
  }
};

/** A second payment like pay_1 that settles a bill of its own. */
function addSecondPayment(db: FakeDatabase) {
  const [payment] = db.rows("payment");
  const [settlement] = db.rows("invoiceSettlement");
  db.rows("payment").push({ ...payment, id: "pay_2" });
  db.rows("invoiceSettlement").push({
    ...settlement,
    paymentId: "pay_2",
    targetPurchaseInvoiceId: "doc-2"
  });
  db.rows("purchaseInvoice").push({
    id: "doc-2",
    companyId: "company-1",
    supplierId: "supp"
  });
  db.rows("externalIntegrationMapping").push({
    integration: "xero",
    companyId: "company-1",
    entityType: "bill",
    entityId: "doc-2",
    externalId: "remote-doc-2",
    metadata: null
  });
}

/** Counts the `currency` reads; with `failFirst`, the first read fails as a
 *  lost connection does. */
function watchCurrencyReads(db: FakeDatabase, failFirst = false) {
  const database = db.database as unknown as {
    selectFrom: (table: string) => { executeTakeFirst: () => Promise<unknown> };
  };
  const selectFrom = database.selectFrom;
  let reads = 0;
  database.selectFrom = (table) => {
    const query = selectFrom(table);
    if (table !== "currency") return query;
    reads++;
    if (failFirst && reads === 1)
      query.executeTakeFirst = () =>
        Promise.reject(new Error("connection reset"));
    return query;
  };
  return () => reads;
}

const providers = {
  rillet: () => rilletProvider(),
  xero: () => xeroProvider(),
  quickbooks: () => qboProvider()
};

const rilletBody = {
  amount: { amount: "100.00", currency: "USD" },
  date: "2026-08-07",
  account_code: "1000",
  external_references: [{ type: "carbon", id: "pay_1" }]
};
const xeroWrite = [
  "PUT",
  "/api.xro/2.0/Payments",
  {
    Payments: [
      {
        Invoice: { InvoiceID: "remote-doc" },
        Account: { Code: "1000" },
        Amount: 100,
        Date: "2026-08-07",
        Reference: "Carbon payment pay_1"
      }
    ]
  }
];
const qboBillPayment = (vendor: string) => [
  "POST",
  "/v3/company/9130357849328710/billpayment",
  {
    VendorRef: { value: vendor },
    TotalAmt: 100,
    TxnDate: "2026-08-07",
    PayType: "Check",
    CheckPayment: { BankAccountRef: { value: "remote-bank-1" } },
    Line: [
      {
        Amount: 100,
        LinkedTxn: [{ TxnId: "remote-doc", TxnType: "Bill" }]
      }
    ]
  }
];

describe("pushing a Carbon payment", () => {
  it.each<[keyof typeof providers, Target, unknown[], string]>([
    [
      "rillet",
      "invoice",
      ["POST", "/invoices/remote-doc/payments", rilletBody],
      "remote-doc:remote-pay"
    ],
    [
      "rillet",
      "bill",
      ["POST", "/bills/remote-doc/payments", rilletBody],
      "bill:remote-doc:remote-pay"
    ],
    [
      "rillet",
      "reimbursement",
      ["POST", "/reimbursements/remote-doc/payments", rilletBody],
      "reimbursement:remote-doc:remote-pay"
    ],
    ["xero", "invoice", xeroWrite, "remote-doc:remote-pay"],
    ["xero", "bill", xeroWrite, "bill:remote-doc:remote-pay"],
    // A reimbursement is an ACCPAY invoice in Xero and a Bill in QuickBooks.
    ["xero", "reimbursement", xeroWrite, "bill:remote-doc:remote-pay"],
    [
      "quickbooks",
      "invoice",
      [
        "POST",
        "/v3/company/9130357849328710/payment",
        {
          CustomerRef: { value: "remote-cust" },
          TotalAmt: 100,
          TxnDate: "2026-08-07",
          DepositToAccountRef: { value: "remote-bank-1" },
          Line: [
            {
              Amount: 100,
              LinkedTxn: [{ TxnId: "remote-doc", TxnType: "Invoice" }]
            }
          ]
        }
      ],
      "remote-doc:remote-pay"
    ],
    [
      "quickbooks",
      "bill",
      qboBillPayment("remote-supp"),
      "bill:remote-doc:remote-pay"
    ],
    [
      "quickbooks",
      "reimbursement",
      qboBillPayment("remote-emp"),
      "bill:remote-doc:remote-pay"
    ]
  ])(
    "%s pays the %s and links the payment",
    async (provider, target, write, externalId) => {
      const { push, mapping } = setup(provider, target);
      expect(await push()).toEqual({
        status: "success",
        action: "created",
        localId: "pay_1",
        remoteId: "remote-pay"
      });
      expect(writes()).toEqual([write]);
      expect(mapping()).toEqual([
        { entityId: "pay_1", externalId, metadata: { origin: "carbon" } }
      ]);
    }
  );

  describe.each(Object.keys(providers) as (keyof typeof providers)[])(
    "%s",
    (provider) => {
      it.each<[string, Parameters<typeof setup>[2]]>([
        ["sync is disabled", { enabled: false }],
        ["the payment is a Draft", { payment: { status: "Draft" } }],
        [
          "the family is in journals mode",
          {
            metadata: {
              settings: { postingSync: { families: { ap: "journals" } } }
            }
          }
        ],
        ["the plan parks it", { settlement: { discountAmount: 5 } }]
      ])("sends nothing while %s", async (_, overrides) => {
        const { push, mapping } = setup(provider, "bill", overrides);
        expect(await push()).toMatchObject({ status: "skipped" });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mapping()).toEqual([]);
      });

      it.each<[string, Target, Parameters<typeof setup>[2], string]>([
        [
          "the document has not synced",
          "bill",
          { unmapped: ["bill"] },
          "UNSYNCED_DOCUMENT"
        ],
        [
          "the reimbursement has not synced",
          "reimbursement",
          { unmapped: ["reimbursement"] },
          "UNSYNCED_DOCUMENT"
        ],
        [
          "the bank account is not mapped",
          "bill",
          { unmapped: ["account"] },
          "UNMAPPED_ACCOUNTS"
        ]
      ])("warns while %s", async (_, target, overrides, errorCode) => {
        const { push, mapping } = setup(provider, target, overrides);
        expect(await push()).toMatchObject({
          status: "error",
          error: { errorCode, warning: true }
        });
        expect(writes()).toEqual([]);
        expect(mapping()).toEqual([]);
      });
    }
  );

  it.each<[Target, string]>([
    ["invoice", "customer"],
    ["bill", "vendor"],
    ["reimbursement", "employeeVendor"]
  ])(
    "QuickBooks warns while the %s's %s has not synced",
    async (target, unmapped) => {
      const { push } = setup("quickbooks", target, { unmapped: [unmapped] });
      expect(await push()).toMatchObject({
        error: { errorCode: "UNSYNCED_DOCUMENT", warning: true }
      });
      expect(writes()).toEqual([]);
    }
  );

  it("Xero warns while the bank account maps to one that is not a bank", async () => {
    const { push } = setup("xero", "bill", { accountCode: "6000" });
    expect(await push()).toMatchObject({
      error: { errorCode: "UNMAPPED_ACCOUNTS", warning: true }
    });
    expect(writes()).toEqual([]);
  });

  // An employee-supplier bill pushed before the native reimbursement entity
  // lives in Rillet's /reimbursements id space; only this stamp says so.
  it("Rillet pays a bill that was pushed as a reimbursement through /reimbursements", async () => {
    const { push, mapping } = setup("rillet", "bill", {
      documentMetadata: { remoteKind: "reimbursement" }
    });
    expect(await push()).toMatchObject({ status: "success" });
    expect(writes()).toEqual([
      ["POST", "/reimbursements/remote-doc/payments", rilletBody]
    ]);
    expect(mapping()).toMatchObject([
      { externalId: "reimbursement:remote-doc:remote-pay" }
    ]);
  });

  it.each([
    ["JPY", 0, 1000, "1000"],
    ["BHD", 3, 0.563, "0.563"]
  ])(
    "Rillet is sent %s at its own %d decimals",
    async (code, decimalPlaces, value, amount) => {
      const { push } = setup("rillet", "bill", {
        payment: { currencyCode: code, totalAmount: value },
        settlement: { appliedAmount: value, sourceAmount: value },
        currencies: [
          { code, companyGroupId: "group-2", decimalPlaces: 2 },
          { code, companyGroupId: "group-1", decimalPlaces }
        ]
      });
      expect(await push()).toMatchObject({ status: "success" });
      expect(writes()[0]?.[2]).toMatchObject({
        amount: { amount, currency: code }
      });
    }
  );

  // Another group's USD at 5 decimals would make the residual 330 minor
  // units and park the payment.
  it.each<[keyof typeof providers, Row]>([
    ["rillet", { amount: { amount: "50.83", currency: "USD" } }],
    ["xero", { Payments: [{ Amount: 50.83 }] }],
    ["quickbooks", { TotalAmt: 50.83, Line: [{ Amount: 50.83 }] }]
  ])(
    "%s is sent the cash of a full payment that leaves a rounding residual",
    async (provider, body) => {
      const { push } = setup(provider, "bill", {
        ...residualPayment,
        currencies: [
          { code: "USD", companyGroupId: "group-2", decimalPlaces: 5 },
          { code: "USD", companyGroupId: "group-1", decimalPlaces: 2 }
        ]
      });
      expect(await push()).toMatchObject({ status: "success" });
      expect(writes()).toMatchObject([
        [expect.any(String), expect.any(String), body]
      ]);
    }
  );

  // A drain pushes all of its claimed payments through one syncer.
  it("reads a currency's decimals once for the payments one syncer pushes", async () => {
    const { db, syncer } = setup("xero", "bill", residualPayment);
    addSecondPayment(db);
    const reads = watchCurrencyReads(db);
    expect(
      await syncer.pushBatchToAccounting(["pay_1", "pay_2"])
    ).toMatchObject({ successCount: 2, errorCount: 0 });
    expect(reads()).toBe(1);
  });

  it("reads a currency's decimals again after a read that failed", async () => {
    const { db, syncer } = setup("xero", "bill", residualPayment);
    const reads = watchCurrencyReads(db, true);
    expect(await syncer.pushToAccounting("pay_1")).toMatchObject({
      status: "error",
      error: "connection reset"
    });
    expect(await syncer.pushToAccounting("pay_1")).toMatchObject({
      status: "success"
    });
    expect(reads()).toBe(2);
  });

  it.each(["xero", "quickbooks"] as const)(
    "%s leaves a voided payment alone",
    async (provider) => {
      const { push } = setup(provider, "bill", {
        payment: { status: "Voided" }
      });
      expect(await push()).toMatchObject({ status: "skipped" });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );
});
