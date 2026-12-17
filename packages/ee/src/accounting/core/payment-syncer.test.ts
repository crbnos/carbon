// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { type LocalPaymentForPush, planPaymentPush } from "./payment-syncer";

type Settlement = LocalPaymentForPush["settlements"][number];

const settlement: Settlement = {
  targetSalesInvoiceId: null,
  targetPurchaseInvoiceId: "pinv-1",
  targetReimbursementId: null,
  appliedAmount: 100,
  sourceAmount: 100,
  sourcePaymentId: null,
  targetExchangeRate: 1,
  fxGainLossAmount: 0,
  discountAmount: 0,
  writeOffAmount: 0
};

function plan(
  settlements: Partial<Settlement>[] = [{}],
  payment: Partial<LocalPaymentForPush> = {},
  family: "ar" | "ap" = "ap",
  options?: { adjustments?: boolean }
) {
  return planPaymentPush(
    "pay_1",
    {
      status: "Posted",
      paymentType: family === "ar" ? "Receipt" : "Disbursement",
      bankAccount: "bank-1",
      currencyCode: "USD",
      currencyDecimalPlaces: 2,
      exchangeRate: 1,
      totalAmount: 140,
      paidDate: "2026-08-07",
      reference: "PAY-1",
      settlements: settlements.map((row) => ({ ...settlement, ...row })),
      ...payment
    },
    family,
    options
  );
}

/** What a settlement with no discount or write-off plans. */
const cashOnly = { discount: 0, writeOff: 0 };

describe("planPaymentPush", () => {
  it.each<
    ["ar" | "ap", Partial<Settlement>, { id: string; entityType: string }]
  >([
    ["ap", {}, { id: "pinv-1", entityType: "bill" }],
    [
      "ap",
      { targetPurchaseInvoiceId: null, targetReimbursementId: "reimb-1" },
      { id: "reimb-1", entityType: "reimbursement" }
    ],
    [
      "ar",
      { targetPurchaseInvoiceId: null, targetSalesInvoiceId: "sinv-1" },
      { id: "sinv-1", entityType: "invoice" }
    ]
  ])(
    "keys a single %s settlement by the payment itself",
    (family, row, target) => {
      expect(plan([row], {}, family)).toEqual({
        settlements: [{ key: "pay_1", target, amount: 100, ...cashOnly }]
      });
    }
  );

  it.each<[string, Partial<Settlement>[], Partial<LocalPaymentForPush>]>([
    ["settles nothing", [], {}],
    ["takes a discount", [{ discountAmount: 5 }], {}],
    ["writes part off", [{ writeOffAmount: 5 }], {}],
    ["spends an earlier credit", [{ sourcePaymentId: "prior-credit" }], {}],
    ["has a zero principal", [{ sourceAmount: 0, appliedAmount: 0 }], {}],
    ["has no principal", [{ sourceAmount: Number.NaN }], {}],
    ["books an exchange gain", [{ fxGainLossAmount: 1 }], {}],
    ["settles a foreign document", [{ targetExchangeRate: 1.1 }], {}],
    ["applies another amount than it pays", [{ appliedAmount: 99 }], {}],
    ["applies more than its cash", [{}], { totalAmount: 99.99 }],
    ["has no total", [{}], { totalAmount: Number.NaN }],
    ["is in a foreign currency", [{}], { exchangeRate: 2 }]
  ])("parks a payment that %s", (_, settlements, payment) => {
    expect(plan(settlements, payment)).toEqual({ skip: expect.any(String) });
  });

  // A provider that sends adjustments closes the document in full: cash 95
  // plus a 3 discount and a 2 write-off settle a 100 bill.
  it("carries a settlement's discount and write-off to a provider that sends them", () => {
    expect(
      plan(
        [
          {
            appliedAmount: 95,
            sourceAmount: 95,
            discountAmount: 3,
            writeOffAmount: 2
          }
        ],
        { totalAmount: 95 },
        "ap",
        { adjustments: true }
      )
    ).toEqual({
      settlements: [
        {
          key: "pay_1",
          target: { id: "pinv-1", entityType: "bill" },
          amount: 95,
          discount: 3,
          writeOff: 2
        }
      ]
    });
  });

  // A full payment closes its document at the base balance, which rounds to
  // the currency's minor unit as cash, so the two differ by half a minor unit
  // at most. Worked example: lines of 30.00 and 20.8333 leave a base balance
  // of 50.8333; a 50.83 payment applies 50.8333 and stores the 0.0033 gap as
  // FX (AP: applied − cash; AR: cash − applied).
  const residual = { appliedAmount: 50.8333, sourceAmount: 50.83 };
  const bill = { id: "pinv-1", entityType: "bill" };

  it.each<
    [
      string,
      Partial<Settlement>,
      Partial<LocalPaymentForPush>,
      "ar" | "ap",
      { id: string; entityType: string },
      number
    ]
  >([
    [
      "a bill's base balance is above the cash",
      { ...residual, fxGainLossAmount: 0.0033 },
      { totalAmount: 50.83 },
      "ap",
      bill,
      50.83
    ],
    [
      "an invoice's base balance is above the receipt",
      {
        ...residual,
        targetPurchaseInvoiceId: null,
        targetSalesInvoiceId: "sinv-1",
        fxGainLossAmount: -0.0033
      },
      { totalAmount: 50.83 },
      "ar",
      { id: "sinv-1", entityType: "invoice" },
      50.83
    ],
    [
      "a bill's base balance is below the cash",
      {
        appliedAmount: 50.8267,
        sourceAmount: 50.83,
        fxGainLossAmount: -0.0033
      },
      { totalAmount: 50.83 },
      "ap",
      bill,
      50.83
    ],
    [
      "a zero-decimal currency leaves a fraction of a unit",
      { appliedAmount: 1000.4, sourceAmount: 1000, fxGainLossAmount: 0.4 },
      { currencyCode: "JPY", currencyDecimalPlaces: 0, totalAmount: 1000 },
      "ap",
      bill,
      1000
    ],
    [
      "a three-decimal currency leaves a fraction of its minor unit",
      { appliedAmount: 10.0004, sourceAmount: 10, fxGainLossAmount: 0.0004 },
      { currencyCode: "BHD", currencyDecimalPlaces: 3, totalAmount: 10 },
      "ap",
      bill,
      10
    ],
    // 50.835 − 50.83 is 0.0050000000000025 in binary floating point.
    [
      "the gap is exactly half a minor unit",
      { appliedAmount: 50.835, sourceAmount: 50.83, fxGainLossAmount: 0.005 },
      { totalAmount: 50.83 },
      "ap",
      bill,
      50.83
    ],
    [
      "a zero-decimal currency leaves exactly half a unit",
      { appliedAmount: 1000.5, sourceAmount: 1000, fxGainLossAmount: 0.5 },
      { currencyCode: "JPY", currencyDecimalPlaces: 0, totalAmount: 1000 },
      "ap",
      bill,
      1000
    ]
  ])(
    "pushes a same-currency payment for its cash amount when %s",
    (_, row, payment, family, target, amount) => {
      expect(plan([row], payment, family)).toEqual({
        settlements: [{ key: "pay_1", target, amount, ...cashOnly }]
      });
    }
  );

  it("pushes each settlement for its cash amount when each carries a rounding residual", () => {
    expect(
      plan(
        [
          {
            targetPurchaseInvoiceId: "pinv-2",
            appliedAmount: 20.8267,
            sourceAmount: 20.83,
            fxGainLossAmount: -0.0033
          },
          { ...residual, fxGainLossAmount: 0.0033 }
        ],
        { totalAmount: 71.66 }
      )
    ).toEqual({
      settlements: [
        { key: "pay_1:pinv-1", target: bill, amount: 50.83, ...cashOnly },
        {
          key: "pay_1:pinv-2",
          target: { id: "pinv-2", entityType: "bill" },
          amount: 20.83,
          ...cashOnly
        }
      ]
    });
  });

  // Each case names the gate that parks it, so one parked by the wrong gate
  // fails.
  const parkedForFx =
    "Payment pay_1 has unsupported FX or non-cash principal — outbound FX payment push is not supported";
  it.each<[string, Partial<Settlement>, Partial<LocalPaymentForPush>, string]>([
    [
      "is over half a minor unit",
      { appliedAmount: 50.8351, sourceAmount: 50.83, fxGainLossAmount: 0.0033 },
      {},
      parkedForFx
    ],
    [
      "is just under one minor unit",
      { appliedAmount: 50.8399, sourceAmount: 50.83, fxGainLossAmount: 0.0033 },
      {},
      parkedForFx
    ],
    // 50.82 − 50.83 is −0.00999999999999801 in binary floating point.
    [
      "reaches one minor unit below the cash",
      { appliedAmount: 50.82, sourceAmount: 50.83, fxGainLossAmount: -0.0099 },
      {},
      parkedForFx
    ],
    [
      "is over half a unit of a zero-decimal currency",
      { appliedAmount: 1000.6, sourceAmount: 1000, fxGainLossAmount: 0.4 },
      { currencyCode: "JPY", currencyDecimalPlaces: 0, totalAmount: 1000 },
      parkedForFx
    ],
    [
      "settles a foreign document",
      { ...residual, fxGainLossAmount: 0.0033, targetExchangeRate: 1.1 },
      {},
      parkedForFx
    ],
    [
      "is in a foreign currency",
      { ...residual, fxGainLossAmount: 0.0033 },
      { exchangeRate: 1.2 },
      "Payment pay_1 is foreign-currency (rate 1.2) — outbound FX payment push is not supported in v1"
    ],
    [
      "books an exchange difference over half a minor unit",
      { ...residual, fxGainLossAmount: 0.0051 },
      {},
      parkedForFx
    ],
    // The provider's copy of a reimbursement is not rounded to the document
    // total: lines of 10.004 and 10.004 leave 20.01 to pay, and the provider
    // holds 20.00, so the payment would overpay it.
    [
      "settles a reimbursement",
      {
        targetPurchaseInvoiceId: null,
        targetReimbursementId: "reimb-1",
        appliedAmount: 20.008,
        sourceAmount: 20.01,
        fxGainLossAmount: -0.002
      },
      {},
      parkedForFx
    ],
    [
      "has a zero principal",
      { appliedAmount: 0.0033, sourceAmount: 0, fxGainLossAmount: 0.0033 },
      {},
      parkedForFx
    ],
    [
      "has no applied amount",
      { appliedAmount: Number.NaN, sourceAmount: 50.83, fxGainLossAmount: 0 },
      {},
      parkedForFx
    ],
    [
      "has no exchange difference amount",
      { ...residual, fxGainLossAmount: Number.NaN },
      {},
      parkedForFx
    ],
    [
      "has no principal",
      {
        appliedAmount: 50.8333,
        sourceAmount: Number.NaN,
        fxGainLossAmount: 0.0033
      },
      {},
      parkedForFx
    ],
    [
      "is in a currency with no configured decimals",
      { ...residual, fxGainLossAmount: 0.0033 },
      { currencyDecimalPlaces: null },
      parkedForFx
    ],
    [
      "is in a currency with negative decimals",
      { ...residual, fxGainLossAmount: 0.0033 },
      { currencyDecimalPlaces: -1 },
      parkedForFx
    ],
    [
      "is in a currency with fractional decimals",
      { ...residual, fxGainLossAmount: 0.0033 },
      { currencyDecimalPlaces: 1.5 },
      parkedForFx
    ],
    // The residual passes the FX gate; the cash gate after it still applies.
    [
      "applies more principal than its cash",
      { ...residual, fxGainLossAmount: 0.0033 },
      { totalAmount: 50.82 },
      "Payment pay_1 settlement principal exceeds its cash total"
    ]
  ])(
    "parks a payment with a rounding residual that %s",
    (_, row, payment, skip) => {
      expect(plan([row], payment)).toEqual({ skip });
    }
  );

  it("parks the whole payment when one of its settlements cannot be pushed", () => {
    expect(
      plan([
        { sourceAmount: 40, appliedAmount: 40 },
        {
          targetPurchaseInvoiceId: "pinv-2",
          sourceAmount: 40,
          appliedAmount: 40,
          discountAmount: 1
        }
      ])
    ).toEqual({ skip: expect.any(String) });
  });
});
