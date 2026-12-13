// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountMappingRows,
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

/** Counts the `currency` reads; with `failFirst`, the first read fails as a
 *  lost connection does. */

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

describe("pushing a Carbon payment", () => {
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
});
