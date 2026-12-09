// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SYNC_CONFIG, ProviderID } from "../../../core/models";
import { REQUIRED_SYNC_SUBSCRIPTIONS } from "../../../core/subscriptions";
import type { Accounting, AccountingEntityType } from "../../../core/types";
import { jsonResponse } from "../../provider-test-fixture";
import {
  buildSageContactPaymentPayload,
  buildSagePurchaseInvoiceLines,
  buildSageSalesInvoiceLines,
  mapChargeToSageOtherPayment,
  mapContactToSageContact,
  mapItemToSageProduct,
  mapJournalEntryToSageJournal,
  mapMemoToSageCreditNote,
  mapReimbursementToSagePurchaseInvoice,
  mapSageContactToLocal,
  normalizeSagePayment,
  SageAccountingProvider,
  sageSyncerRegistry,
  type SageTaxContext
} from "../index";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function makeProvider(
  overrides: Partial<
    ConstructorParameters<typeof SageAccountingProvider>[0]
  > = {}
) {
  return new SageAccountingProvider({
    companyId: "co-1",
    clientId: "sage-client",
    clientSecret: "sage-secret",
    accessToken: "at-1",
    refreshToken: "rt-1",
    tenantId: "biz-1",
    syncConfig: DEFAULT_SYNC_CONFIG,
    ...overrides
  });
}

describe("SageAccountingProvider", () => {
  it("exchanges OAuth code using form-body clientAuth (no Basic header)", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        access_token: "at-new",
        refresh_token: "rt-new",
        expires_in: 300
      })
    );

    const provider = makeProvider();
    const creds = await provider.authenticate(
      "code-123",
      "https://app.example.com/api/integrations/sage/oauth"
    );

    expect(creds).toMatchObject({
      type: "oauth2",
      accessToken: "at-new",
      refreshToken: "rt-new"
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://oauth.accounting.sage.com/token");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    const body = init?.body as URLSearchParams;
    expect(body.get("client_id")).toBe("sage-client");
    expect(body.get("client_secret")).toBe("sage-secret");
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-123");
  });

  it("sends X-Business header and refreshes once on 401 before retrying", async () => {
    const onTokenRefresh = vi.fn();
    fetchMock
      .mockResolvedValueOnce(jsonResponse([{ $message: "expired" }], 401))
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "at-refreshed",
          refresh_token: "rt-refreshed",
          expires_in: 300
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ base_currency: { id: "GBP", displayed_as: "GBP" } })
      );

    const provider = makeProvider({ onTokenRefresh });
    const settings = await provider.getFinancialSettings();

    expect(settings?.base_currency?.id).toBe("GBP");
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
    const [, retryInit] = fetchMock.mock.calls[2]!;
    const retryHeaders = retryInit?.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe("Bearer at-refreshed");
    expect(retryHeaders["X-Business"]).toBe("biz-1");
  });

  it("omits X-Business on listBusinesses and paginates listChartOfAccounts with attributes=all", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          $items: [{ id: "biz-1", name: "Acme UK", displayed_as: "Acme UK" }]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          $items: [
            {
              id: "la-1",
              nominal_code: 4000,
              display_name: "Sales",
              included_in_chart: true
            },
            {
              id: "la-hidden",
              nominal_code: 9999,
              display_name: "Hidden",
              included_in_chart: false
            }
          ],
          $next: null
        })
      );

    const provider = makeProvider();
    const businesses = await provider.listBusinesses();
    expect(businesses).toHaveLength(1);
    expect(businesses[0]!.id).toBe("biz-1");
    const bizHeaders = fetchMock.mock.calls[0]![1]?.headers as Record<
      string,
      string
    >;
    expect(bizHeaders["X-Business"]).toBeUndefined();

    const accounts = await provider.listChartOfAccounts();
    expect(accounts).toEqual([{ id: "la-1", code: "4000", name: "Sales" }]);
    const coaUrl = String(fetchMock.mock.calls[1]![0]);
    expect(coaUrl).toContain("attributes=all");
    expect(coaUrl).toContain("show_included_in_chart=true");
  });

  it("normalizes Sage 0-100 tax rate percentages into 0-1 TaxRateOptions", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          $items: [
            {
              id: "GB_STANDARD",
              name: "Standard",
              percentage: 20,
              is_visible: true
            },
            {
              id: "GB_HIDDEN",
              name: "Hidden",
              percentage: 5,
              is_visible: false
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          $items: [
            {
              id: "GB_STANDARD",
              name: "Standard",
              percentage: "20.0",
              is_visible: true
            }
          ]
        })
      );

    const provider = makeProvider();
    const { options, directions } = await provider.listTaxRateOptions();

    expect(directions).toEqual(["sales", "purchase"]);
    expect(options).toEqual([
      { id: "GB_STANDARD", name: "Standard", rate: 0.2, direction: "sales" },
      { id: "GB_STANDARD", name: "Standard", rate: 0.2, direction: "purchase" }
    ]);
  });

  it("declares externalAddressing.account as 'id' and supports incremental payment pull", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        $items: [
          {
            id: "pay-1",
            transaction_type: { id: "CUSTOMER_RECEIPT" },
            updated_at: "2026-12-01T10:00:00Z",
            allocated_artefacts: [{ artefact: { id: "inv-1" }, amount: 120 }]
          },
          {
            id: "pay-2",
            transaction_type: { id: "VENDOR_PAYMENT" },
            updated_at: "2026-12-01T11:00:00Z",
            allocated_artefacts: [{ artefact: { id: "bill-1" }, amount: 50 }]
          }
        ]
      })
    );

    const provider = makeProvider();
    expect(provider.capabilities.externalAddressing?.account).toBe("id");
    expect(provider.capabilities.supportsWebhooks).toBe(false);

    const { changes } = await provider.listChanges({
      since: "2026-12-01T00:00:00Z"
    });
    expect(changes).toEqual([
      {
        entityType: "payment",
        remoteId: "inv-1:pay-1",
        updatedAt: "2026-12-01T10:00:00Z",
        dependsOnMapping: { entityType: "invoice", remoteId: "inv-1" }
      },
      {
        entityType: "payment",
        remoteId: "bill:bill-1:pay-2",
        updatedAt: "2026-12-01T11:00:00Z",
        dependsOnMapping: { entityType: "bill", remoteId: "bill-1" }
      }
    ]);
  });
});

describe("sageSyncerRegistry completeness", () => {
  it("registers all 11 syncers matching REQUIRED_SYNC_SUBSCRIPTIONS", () => {
    const tableToEntities: Record<string, AccountingEntityType[]> = {
      customer: ["customer"],
      supplier: ["vendor"],
      salesInvoice: ["invoice"],
      purchaseInvoice: ["bill"],
      charge: ["charge"],
      memo: ["creditMemo", "supplierCredit"],
      reimbursement: ["reimbursement"],
      journal: ["journalEntry"],
      payment: ["payment"]
    };

    for (const sub of REQUIRED_SYNC_SUBSCRIPTIONS[ProviderID.SAGE]) {
      const entities = tableToEntities[sub.table];
      expect(entities?.length).toBeGreaterThan(0);
      for (const entity of entities!) {
        expect(typeof sageSyncerRegistry[entity]).toBe("function");
      }
    }
    expect(Object.keys(sageSyncerRegistry).sort()).toEqual([
      "bill",
      "charge",
      "creditMemo",
      "customer",
      "invoice",
      "item",
      "journalEntry",
      "payment",
      "reimbursement",
      "supplierCredit",
      "vendor"
    ]);
  });
});

describe("Sage entity mappers", () => {
  const sampleContact: Accounting.Contact = {
    id: "cust-1",
    companyId: "co-1",
    name: "Acme Corp",
    firstName: "Jane",
    lastName: "Doe",
    email: "jane@acme.test",
    taxId: "GB123456789",
    currencyCode: "GBP",
    website: null,
    balance: null,
    creditLimit: null,
    paymentTerms: null,
    workPhone: "555-0100",
    mobilePhone: null,
    fax: null,
    homePhone: null,
    isCustomer: true,
    isVendor: false,
    updatedAt: "2026-12-01T00:00:00Z",
    raw: {},
    addresses: [
      {
        label: "HQ",
        type: null,
        line1: "1 Main St",
        line2: null,
        city: "London",
        region: null,
        postalCode: "EC1A 1BB",
        country: "GB"
      }
    ]
  };

  it("maps customer and vendor contacts with distinct contact_type_ids and round-trips to local", () => {
    const customerPayload = mapContactToSageContact(sampleContact, "CUSTOMER");
    expect(customerPayload.contact_type_ids).toEqual(["CUSTOMER"]);
    expect(customerPayload.main_contact_person?.email).toBe("jane@acme.test");
    expect(customerPayload.main_address?.country_id).toBe("GB");

    const vendorPayload = mapContactToSageContact(sampleContact, "VENDOR");
    expect(vendorPayload.contact_type_ids).toEqual(["VENDOR"]);

    const local = mapSageContactToLocal(
      {
        id: "sage-c-1",
        name: "Acme Corp",
        tax_number: "GB123456789",
        currency: { id: "GBP" },
        main_contact_person: { name: "Jane Doe", email: "jane@acme.test" }
      },
      { companyId: "co-1", isCustomer: true }
    );
    expect(local).toMatchObject({
      name: "Acme Corp",
      firstName: "Jane",
      lastName: "Doe",
      email: "jane@acme.test",
      isCustomer: true,
      isVendor: false
    });
  });

  it("maps items to non-stock Sage products", () => {
    const payload = mapItemToSageProduct({
      item: {
        id: "item-1",
        code: "PART-001",
        name: "Bracket",
        description: "Steel bracket",
        companyId: "co-1",
        type: "Part",
        unitOfMeasureCode: "EA",
        unitCost: 12.5,
        unitSalePrice: 25,
        isPurchased: true,
        isSold: true,
        isTrackedAsInventory: true,
        updatedAt: "2026-12-01T00:00:00Z"
      },
      salesLedgerAccountId: "la-sales",
      purchaseLedgerAccountId: "la-cogs",
      decimalPlaces: 2,
      salesPriceTypeId: "price-1"
    });

    expect(payload).toMatchObject({
      item_code: "PART-001",
      description: "Steel bracket",
      sales_ledger_account_id: "la-sales",
      purchase_ledger_account_id: "la-cogs",
      cost_price: 12.5,
      sales_prices: [
        {
          price: 25,
          price_includes_tax: false,
          product_sales_price_type_id: "price-1"
        }
      ]
    });
  });

  it("builds taxed sales invoice and purchase invoice lines", () => {
    const tax: SageTaxContext = {
      mappings: new Map([
        [
          "tc-std:sales",
          {
            taxCodeId: "tc-std",
            direction: "sales",
            externalId: "GB_STANDARD",
            externalName: "Standard",
            externalRate: 0.2
          }
        ],
        [
          "tc-std:purchase",
          {
            taxCodeId: "tc-std",
            direction: "purchase",
            externalId: "GB_STANDARD",
            externalName: "Standard",
            externalRate: 0.2
          }
        ]
      ]),
      options: [
        { id: "GB_STANDARD", name: "Standard", rate: 0.2, direction: "sales" },
        {
          id: "GB_STANDARD",
          name: "Standard",
          rate: 0.2,
          direction: "purchase"
        }
      ],
      facts: {
        reverseChargeCodeIds: new Set(),
        noTaxCodeFallback: new Set(),
        taxCodeNames: new Map([["tc-std", "UK Standard"]])
      }
    };

    const salesLines = buildSageSalesInvoiceLines({
      document: {
        invoiceId: "INV-001",
        currencyCode: "GBP",
        decimalPlaces: 2,
        subtotal: 100,
        totalTax: 20,
        totalAmount: 120,
        balance: 120,
        components: [
          {
            id: "c-1",
            sourceLineId: "l-1",
            kind: "Merchandise",
            itemId: null,
            itemCode: null,
            invoiceLineType: "Part",
            serviceJobId: null,
            description: "Widget",
            quantity: 1,
            unitAmount: 100,
            netAmount: 100,
            taxPercent: 0.2,
            taxAmount: 20,
            taxCodeId: "tc-std"
          }
        ]
      },
      salesLedgerAccountId: "la-sales",
      serviceLedgerAccountId: null,
      shippingLedgerAccountId: null,
      tax
    });

    expect(salesLines).toEqual([
      {
        description: "Widget",
        ledger_account_id: "la-sales",
        quantity: 1,
        unit_price: 100,
        tax_rate_id: "GB_STANDARD",
        tax_amount: 20
      }
    ]);

    const billLines = buildSagePurchaseInvoiceLines({
      bill: {
        id: "bill-1",
        companyId: "co-1",
        invoiceId: "PI-001",
        supplierId: "sup-1",
        supplierExternalId: "sage-v-1",
        status: "Open",
        dateIssued: "2026-12-01",
        dateDue: "2026-12-31",
        datePaid: null,
        currencyCode: "GBP",
        exchangeRate: 1,
        subtotal: 100,
        totalTax: 20,
        totalDiscount: 0,
        totalAmount: 120,
        balance: 120,
        supplierReference: "SUP-9",
        updatedAt: "2026-12-01T00:00:00Z",
        lines: []
      },
      lines: [
        {
          leg: {
            id: "jl-1",
            accountId: "acc-exp",
            amount: 100,
            description: "Raw steel"
          },
          amount: 100,
          tax: { taxCodeId: "tc-std", taxPercent: 0.2, taxAmount: 20 }
        }
      ],
      accountIdsById: new Map([["acc-exp", "la-exp"]]),
      decimalPlaces: 2,
      tax
    });

    expect(billLines).toEqual([
      {
        description: "Raw steel",
        ledger_account_id: "la-exp",
        quantity: 1,
        unit_price: 100,
        tax_rate_id: "GB_STANDARD",
        tax_amount: 20
      }
    ]);
  });

  it("maps balanced journal entries and reversals onto debit/credit lines", () => {
    const journal: Accounting.JournalEntry = {
      id: "je-1",
      companyId: "co-1",
      journalEntryId: "JE-0001",
      description: "Purchase Receipt",
      postingDate: "2026-12-01",
      status: "Posted",
      sourceType: "Purchase Receipt",
      reversalOfId: null,
      reversedById: null,
      reversal: false,
      updatedAt: "2026-12-01T00:00:00Z",
      lines: [
        { id: "l1", accountId: "a1", amount: 250.5, description: "Inventory" },
        { id: "l2", accountId: "a2", amount: -250.5, description: "GRNI" }
      ]
    };
    const accountIdsById = new Map([
      ["a1", "la-inv"],
      ["a2", "la-grni"]
    ]);

    const payload = mapJournalEntryToSageJournal({
      journal,
      accountIdsById,
      pushDate: "2026-12-01"
    });
    expect(payload.reference).toBe("JE-0001");
    expect(payload.journal_lines).toEqual([
      {
        ledger_account_id: "la-inv",
        debit: 250.5,
        credit: 0,
        details: "Inventory"
      },
      { ledger_account_id: "la-grni", debit: 0, credit: 250.5, details: "GRNI" }
    ]);

    const reversal = mapJournalEntryToSageJournal({
      journal: { ...journal, reversal: true },
      accountIdsById,
      pushDate: "2026-12-02"
    });
    expect(reversal.reference).toBe("REV-JE-0001");
    expect(reversal.journal_lines[0]).toMatchObject({
      debit: 0,
      credit: 250.5
    });
    expect(reversal.journal_lines[1]).toMatchObject({
      debit: 250.5,
      credit: 0
    });
  });

  it("normalizes pulled contact payments and builds allocated outbound payloads", () => {
    const normalized = normalizeSagePayment(
      {
        id: "cp-1",
        date: "2026-12-05",
        total_amount: 120,
        reference: "WIRE-42",
        currency: { id: "GBP" },
        allocated_artefacts: [{ artefact: { id: "inv-1" }, amount: 120 }]
      },
      "inv-1:cp-1"
    );
    expect(normalized).toMatchObject({
      family: "ar",
      documentRemoteId: "inv-1",
      paymentRemoteId: "cp-1",
      amount: 120,
      paidDate: "2026-12-05",
      reference: "WIRE-42",
      status: "settled"
    });

    const outbound = buildSageContactPaymentPayload({
      family: "ap",
      contactId: "sage-v-1",
      bankAccountId: "bank-1",
      paymentMethodId: "ELECTRONIC",
      documentRemoteId: "bill-1",
      amount: 75.25,
      decimalPlaces: 2,
      paidDate: "2026-12-06",
      reference: "PAY-10"
    });
    expect(outbound).toEqual({
      transaction_type_id: "VENDOR_PAYMENT",
      contact_id: "sage-v-1",
      bank_account_id: "bank-1",
      payment_method_id: "ELECTRONIC",
      date: "2026-12-06",
      total_amount: 75.25,
      reference: "PAY-10",
      allocated_artefacts: [{ artefact_id: "bill-1", amount: 75.25 }]
    });
  });

  it("maps AR credit memos and AP supplier credits onto Sage credit notes", () => {
    const tax: SageTaxContext = {
      mappings: new Map([
        [
          "tc-std:sales",
          {
            taxCodeId: "tc-std",
            direction: "sales",
            externalId: "GB_STANDARD",
            externalName: "Standard",
            externalRate: 0.2
          }
        ]
      ]),
      options: [
        { id: "GB_STANDARD", name: "Standard", rate: 0.2, direction: "sales" },
        { id: "GB_ZERO", name: "Zero", rate: 0, direction: "purchase" }
      ],
      facts: {
        reverseChargeCodeIds: new Set(),
        noTaxCodeFallback: new Set(),
        taxCodeNames: new Map([["tc-std", "UK Standard"]])
      }
    };

    const salesCredit = mapMemoToSageCreditNote({
      memo: {
        id: "m-1",
        companyId: "co-1",
        memoId: "CM-001",
        direction: "Credit",
        status: "Posted",
        customerId: "cust-1",
        supplierId: null,
        memoDate: "2026-12-01",
        postingDate: "2026-12-02",
        currencyCode: "GBP",
        baseCurrencyCode: "GBP",
        decimalPlaces: 2,
        exchangeRate: 1,
        amount: 120,
        taxAmount: 20,
        taxCodeId: "tc-std",
        reasonAccount: "acc-rev",
        reference: "RMA-1",
        notes: "Damaged goods",
        updatedAt: "2026-12-02T00:00:00Z"
      },
      contactId: "sage-c-1",
      reasonLedgerAccountId: "la-sales",
      taxDirection: "sales",
      tax
    });
    expect(salesCredit).toMatchObject({
      contact_id: "sage-c-1",
      date: "2026-12-02",
      reference: "CM-001",
      contact_reference: "RMA-1",
      credit_note_lines: [
        {
          description: "Damaged goods",
          ledger_account_id: "la-sales",
          unit_price: 100,
          tax_rate_id: "GB_STANDARD",
          tax_amount: 20
        }
      ]
    });

    const purchaseCredit = mapMemoToSageCreditNote({
      memo: {
        id: "m-2",
        companyId: "co-1",
        memoId: "SC-001",
        direction: "Debit",
        status: "Posted",
        customerId: null,
        supplierId: "sup-1",
        memoDate: "2026-12-03",
        postingDate: "2026-12-03",
        currencyCode: "GBP",
        baseCurrencyCode: "GBP",
        decimalPlaces: 2,
        exchangeRate: 1,
        amount: 50,
        taxAmount: 0,
        taxCodeId: null,
        reasonAccount: "acc-exp",
        reference: "VN-9",
        notes: null,
        updatedAt: "2026-12-03T00:00:00Z"
      },
      contactId: "sage-v-1",
      reasonLedgerAccountId: "la-exp",
      taxDirection: "purchase",
      tax
    });
    expect(purchaseCredit).toMatchObject({
      contact_id: "sage-v-1",
      reference: "SC-001",
      vendor_reference: "VN-9",
      credit_note_lines: [
        {
          ledger_account_id: "la-exp",
          unit_price: 50,
          tax_rate_id: "GB_ZERO"
        }
      ]
    });
  });

  it("maps card charges to OTHER_PAYMENT and refunds to OTHER_RECEIPT", () => {
    const accountIdsById = new Map([
      ["acc-travel", "la-travel"],
      ["acc-card", "la-card"]
    ]);
    const baseCharge = {
      id: "ch-1",
      companyId: "co-1",
      chargeId: "CHG-001",
      status: "Posted" as const,
      supplierId: "sup-1",
      supplierExternalId: "sage-v-1",
      merchantName: "British Airways",
      memo: "Flight",
      updatedAt: "2026-12-01T00:00:00Z"
    };
    const costing = {
      lines: [
        {
          id: "jl-1",
          accountId: "acc-travel",
          amount: 300,
          description: "Airfare"
        }
      ],
      documentTotal: 300,
      decimalPlaces: 2,
      postingDate: "2026-12-01",
      transactionDate: "2026-12-01",
      exchangeRate: 1,
      cardAccountId: "acc-card"
    };

    const spend = mapChargeToSageOtherPayment({
      charge: { ...baseCharge, type: "Charge" },
      costing,
      vendorRemoteId: "sage-v-1",
      bankAccountId: "bank-card",
      accountIdsById,
      paymentMethodId: "CREDIT_DEBIT"
    });
    expect(spend).toMatchObject({
      transaction_type_id: "OTHER_PAYMENT",
      bank_account_id: "bank-card",
      contact_id: "sage-v-1",
      total_amount: 300,
      payment_lines: [
        {
          ledger_account_id: "la-travel",
          details: "British Airways",
          net_amount: 300,
          total_amount: 300
        }
      ]
    });

    const refund = mapChargeToSageOtherPayment({
      charge: { ...baseCharge, type: "Credit" },
      costing: {
        ...costing,
        documentTotal: -300,
        lines: [
          {
            id: "jl-2",
            accountId: "acc-travel",
            amount: -300,
            description: "Refund"
          }
        ]
      },
      vendorRemoteId: "sage-v-1",
      bankAccountId: "bank-card",
      accountIdsById
    });
    expect(refund.transaction_type_id).toBe("OTHER_RECEIPT");
    expect(refund.total_amount).toBe(300);

    const contra = mapChargeToSageOtherPayment({
      charge: { ...baseCharge, type: "Charge" },
      costing: {
        ...costing,
        documentTotal: 100,
        lines: [
          {
            id: "jl-3",
            accountId: "acc-travel",
            amount: 120,
            description: "Airfare"
          },
          {
            id: "jl-4",
            accountId: "acc-travel",
            amount: -20,
            description: "Rebate"
          }
        ]
      },
      vendorRemoteId: "sage-v-1",
      bankAccountId: "bank-card",
      accountIdsById
    });
    expect(contra.total_amount).toBe(100);
    expect(contra.payment_lines.map((l) => l.total_amount)).toEqual([120, -20]);
  });

  it("maps employee reimbursements onto Sage purchase invoices", () => {
    const payload = mapReimbursementToSagePurchaseInvoice({
      reimbursement: {
        id: "r-1",
        companyId: "co-1",
        reimbursementId: "REIMB-2026-12-000001",
        employeeId: "emp-1",
        status: "Posted",
        integration: "ramp",
        reimbursementDate: "2026-12-04",
        postingDate: "2026-12-04",
        currencyCode: "GBP",
        baseCurrencyCode: "GBP",
        decimalPlaces: 2,
        exchangeRate: 1,
        amount: 45,
        payableAccountId: "acc-reimb-ap",
        reference: "EXP-7",
        notes: "Client lunch",
        updatedAt: "2026-12-04T00:00:00Z",
        employee: {
          id: "emp-1",
          firstName: "Alex",
          lastName: "Smith",
          email: "alex@acme.test"
        },
        employeeVendorExternalId: "sage-emp-v-1",
        lines: [
          {
            id: "rl-1",
            accountId: "acc-meals",
            description: "Lunch",
            amount: 45,
            sequence: 1,
            dimensions: []
          }
        ]
      },
      contactId: "sage-emp-v-1",
      accountIdsById: new Map([["acc-meals", "la-meals"]]),
      zeroPurchaseTaxRateId: "GB_ZERO"
    });

    expect(payload).toMatchObject({
      contact_id: "sage-emp-v-1",
      date: "2026-12-04",
      due_date: "2026-12-04",
      reference: "REIMB-2026-12-000001",
      vendor_reference: "EXP-7",
      invoice_lines: [
        {
          description: "Lunch",
          ledger_account_id: "la-meals",
          unit_price: 45,
          tax_rate_id: "GB_ZERO"
        }
      ]
    });
  });
});
