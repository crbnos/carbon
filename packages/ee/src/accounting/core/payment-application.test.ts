// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  type NormalizedPayment,
  type PaymentDraftFacts,
  planPaymentDraft,
  providerPaymentChange
} from "./payment-application";

// The reads and writes around the plan (tenant and provider scope, the
// existing payment, the rows written) are covered against Postgres by
// tests/integration/**/accounting-sync/payment-pull.ee.test.ts.

/** A EUR 110 payment at 1.1 on a EUR invoice carried at 1.25, USD company. */
function plan(
  normalized: Partial<NormalizedPayment> = {},
  facts: Partial<PaymentDraftFacts> = {},
  document: Partial<PaymentDraftFacts["documents"][number]> = {}
) {
  return planPaymentDraft(
    {
      providerId: "qbo",
      paymentMappingId: "remote-1:pay-remote",
      mappings: [{ entityId: "inv-1", externalId: "remote-1" }],
      documents: [{ ...invoice, ...document }],
      company: { baseCurrencyCode: "USD", companyGroupId: "group-1" },
      currencies: [
        { code: "EUR", decimalPlaces: 2 },
        { code: "GBP", decimalPlaces: 2 }
      ],
      existingPayment: null,
      ...facts
    },
    {
      family: "ar",
      documentRemoteId: "remote-1",
      paymentRemoteId: "pay-remote",
      amount: 110,
      currencyCode: "EUR",
      exchangeRate: 1.1,
      paidDate: "2026-09-07",
      reference: "remote",
      status: "settled",
      ...normalized
    }
  );
}

const invoice = {
  id: "inv-1",
  partyId: "party-1",
  currencyCode: "EUR",
  exchangeRate: 1.25,
  totalAmount: 1000,
  balance: 1000
};

const twoDocuments = {
  mappings: [
    { entityId: "inv-1", externalId: "remote-1" },
    { entityId: "inv-2", externalId: "remote-2" }
  ],
  documents: [invoice, { ...invoice, id: "inv-2" }]
};
const linkedDocuments = [
  { remoteId: "remote-1", amount: 55 },
  { remoteId: "remote-2", amount: 55 }
];

describe("planPaymentDraft", () => {
  // EUR 110 at 1.1 is USD 100 of cash; at the invoice's 1.25 it clears USD 88.
  it.each([
    [
      "ar",
      "Receipt",
      { customerId: "party-1", supplierId: null },
      { targetSalesInvoiceId: "inv-1" },
      12
    ],
    [
      "ap",
      "Disbursement",
      { customerId: null, supplierId: "party-1" },
      { targetPurchaseInvoiceId: "inv-1" },
      -12
    ]
  ] as const)(
    "carries cash at the payment rate and the %s document at its own",
    (family, paymentType, party, target, fxGainLossAmount) => {
      expect(plan({ family })).toEqual({
        postAction: "post",
        payment: {
          paymentType,
          ...party,
          paymentDate: "2026-09-07",
          postingDate: "2026-09-07",
          currencyCode: "EUR",
          exchangeRate: 1.1,
          totalAmount: 110,
          reference: "remote"
        },
        settlements: [
          {
            ...target,
            appliedAmount: 88,
            sourceAmount: 110,
            sourcePaymentId: null,
            fxGainLossAmount,
            discountAmount: 0,
            writeOffAmount: 0,
            sourceExchangeRate: 1.1,
            targetExchangeRate: 1.25,
            appliedDate: "2026-09-07"
          }
        ]
      });
    }
  );

  it("keeps document principal beyond a tiny base carrying amount", () => {
    expect(
      plan({ amount: 160.01, exchangeRate: 16000 }, {}, { exchangeRate: 16000 })
    ).toMatchObject({
      settlements: [{ sourceAmount: 160.01, appliedAmount: 0.01 }]
    });
  });

  it("settles every mapped document and drops an unmapped one", () => {
    expect(
      plan(
        {
          linkedDocuments: [
            ...linkedDocuments,
            { remoteId: "another-instance", amount: 1 }
          ]
        },
        twoDocuments
      )
    ).toMatchObject({
      settlements: [
        { targetSalesInvoiceId: "inv-1", sourceAmount: 55 },
        { targetSalesInvoiceId: "inv-2", sourceAmount: 55 }
      ]
    });
  });

  it("writes no settlement for a zero application", () => {
    expect(
      plan(
        {
          linkedDocuments: [
            { remoteId: "remote-1", amount: 110 },
            { remoteId: "remote-2", amount: 0 }
          ]
        },
        twoDocuments
      )
    ).toMatchObject({ settlements: [{ targetSalesInvoiceId: "inv-1" }] });
  });

  it("takes rate 1 for a rate the provider omits on a base-currency document", () => {
    expect(
      plan(
        { exchangeRate: null },
        { company: { baseCurrencyCode: "EUR", companyGroupId: "group-1" } },
        { exchangeRate: 1 }
      )
    ).toMatchObject({ payment: { exchangeRate: 1, totalAmount: 110 } });
  });

  it("takes the document's currency when the provider omits it", () => {
    expect(plan({ currencyCode: null })).toMatchObject({
      payment: { currencyCode: "EUR" }
    });
  });

  it.each([
    ["no mapping", {}, { mappings: [] }, {}, "No mapped invoice"],
    [
      "a mapping without a document id",
      {},
      { mappings: [{ entityId: "inv-1", externalId: null }] },
      {},
      "Invalid provider document mapping"
    ],
    [
      "two documents mapped to one provider document",
      {},
      {
        mappings: [
          { entityId: "inv-1", externalId: "remote-1" },
          { entityId: "inv-2", externalId: "remote-1" }
        ]
      },
      {},
      "Ambiguous provider document mapping"
    ],
    [
      "a mapped document the company does not hold",
      {},
      { documents: [] },
      {},
      "Mapped invoice inv-1 is missing"
    ],
    [
      "documents of two parties",
      { linkedDocuments },
      {
        ...twoDocuments,
        documents: [invoice, { ...invoice, id: "inv-2", partyId: "other" }]
      },
      {},
      "different parties"
    ],
    [
      "documents in two currencies",
      { linkedDocuments },
      {
        ...twoDocuments,
        documents: [invoice, { ...invoice, id: "inv-2", currencyCode: "GBP" }]
      },
      {},
      "document currency pair"
    ],
    [
      "one document applied twice",
      { linkedDocuments: [linkedDocuments[0]!, linkedDocuments[0]!] },
      {},
      {},
      "Duplicate provider payment document application"
    ],
    [
      "a payment in another currency than the document",
      { currencyCode: "GBP" },
      {},
      {},
      "Unsupported payment/document currency pair"
    ],
    ["a zero document rate", {}, {}, { exchangeRate: 0 }, "rate"],
    ["a NaN document rate", {}, {}, { exchangeRate: Number.NaN }, "rate"],
    [
      "a base-currency document off rate 1",
      {},
      { company: { baseCurrencyCode: "EUR", companyGroupId: "group-1" } },
      {},
      "Base-currency document requires identity exchange rate"
    ],
    [
      "a base-currency payment off rate 1",
      {},
      { company: { baseCurrencyCode: "EUR", companyGroupId: "group-1" } },
      { exchangeRate: 1 },
      "Base-currency payment requires identity exchange rate"
    ],
    [
      "an omitted rate on a foreign payment",
      { exchangeRate: null },
      {},
      {},
      "exchange rate is required"
    ],
    ["a zero payment rate", { exchangeRate: 0 }, {}, {}, "rate"],
    [
      "a payment above the open balance",
      {},
      {},
      { balance: 87.99 },
      "Payment of 110 EUR is more than the 109.99 EUR still open"
    ],
    [
      "a currency the company's group does not hold",
      {},
      { currencies: [{ code: "USD", decimalPlaces: 2 }] },
      {},
      "currency precision is required"
    ],
    [
      "more decimals than the currency settles",
      { amount: 110.001 },
      {},
      {},
      "document currency precision"
    ],
    ["a zero total", { amount: 0 }, {}, {}, "must be positive"],
    [
      "applications above the payment total",
      { amount: 109.99, linkedDocuments },
      twoDocuments,
      {},
      "Linked principal exceeds payment total"
    ]
  ] as [
    string,
    Partial<NormalizedPayment>,
    Partial<PaymentDraftFacts>,
    Partial<PaymentDraftFacts["documents"][number]>,
    string
  ][])("refuses %s", (_, normalized, facts, document, message) => {
    expect(() => plan(normalized, facts, document)).toThrow(message);
  });

  it.each([
    ["settled", "Posted", "none"],
    ["failed", "Posted", "void"],
    ["void", "Posted", "void"],
    ["void", "Draft", "none"],
    ["void", "Voided", "none"]
  ] as const)(
    "a %s provider payment on a %s Carbon payment: %s",
    (status, existing, postAction) => {
      expect(
        plan(
          { status },
          { existingPayment: { id: "pay-row", status: existing } }
        )
      ).toEqual({ postAction, paymentRowId: "pay-row" });
    }
  );

  it.each(["Draft", "Voided"])(
    "drafts a settled payment again while the Carbon payment is %s",
    (status) => {
      expect(
        plan({}, { existingPayment: { id: "pay-row", status } })
      ).toMatchObject({ postAction: "post" });
    }
  );

  // Live: a provider payment whose first document only the provider has was
  // deleted there; resolving that document threw before the void.
  it("voids a recorded payment whose documents the provider no longer names", () => {
    expect(
      plan(
        { status: "void" },
        { mappings: [], existingPayment: { id: "pay-row", status: "Posted" } }
      )
    ).toEqual({ postAction: "void", paymentRowId: "pay-row" });
  });

  it("refuses to void a payment Carbon never recorded", () => {
    expect(() => plan({ status: "void" })).toThrow("nothing to void");
  });
});

describe("providerPaymentChange", () => {
  // Live: a payment edited from 100 to 80 in QuickBooks left Carbon at 100
  // with the pull row reading Completed.
  it("warns when the provider's payment no longer totals what Carbon recorded", () => {
    expect(
      providerPaymentChange({
        providerId: "quickbooks",
        paymentRemoteId: "204",
        recorded: 100,
        remoteTotal: 80
      })
    ).toMatchObject({ errorCode: "PROVIDER_CHANGED", warning: true });
  });

  it("is quiet while the totals match to the cent", () => {
    expect(
      providerPaymentChange({
        providerId: "quickbooks",
        paymentRemoteId: "204",
        recorded: 100,
        remoteTotal: 100.001
      })
    ).toBeNull();
  });
});
