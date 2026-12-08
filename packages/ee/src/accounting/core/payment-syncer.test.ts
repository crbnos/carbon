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
  family: "ar" | "ap" = "ap"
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
    family
  );
}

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
        settlements: [{ key: "pay_1", target, amount: 100 }]
      });
    }
  );

  it("fans out one keyed payment per document, in document order", () => {
    expect(
      plan([
        {
          targetPurchaseInvoiceId: "pinv-2",
          appliedAmount: 40,
          sourceAmount: 40
        },
        {}
      ])
    ).toEqual({
      settlements: [
        {
          key: "pay_1:pinv-1",
          target: { id: "pinv-1", entityType: "bill" },
          amount: 100
        },
        {
          key: "pay_1:pinv-2",
          target: { id: "pinv-2", entityType: "bill" },
          amount: 40
        }
      ]
    });
  });

  it("has no target for a settlement of the other family", () => {
    expect(plan([{}], {}, "ar")).toMatchObject({
      settlements: [{ target: null }]
    });
  });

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

  // A full payment closes its document at the base balance, which rounds to
  // the currency's minor unit as cash. Worked example: lines of 30.00 and
  // 20.8333 leave a base balance of 50.8333; a 50.83 payment applies 50.8333
  // and stores the 0.0033 gap as FX (AP: applied − cash; AR: cash − applied).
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
    [
      "the gap is just under one minor unit",
      { appliedAmount: 50.8399, sourceAmount: 50.83, fxGainLossAmount: 0.0099 },
      { totalAmount: 50.83 },
      "ap",
      bill,
      50.83
    ]
  ])(
    "pushes a same-currency payment for its cash amount when %s",
    (_, row, payment, family, target, amount) => {
      expect(plan([row], payment, family)).toEqual({
        settlements: [{ key: "pay_1", target, amount }]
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
        { key: "pay_1:pinv-1", target: bill, amount: 50.83 },
        {
          key: "pay_1:pinv-2",
          target: { id: "pinv-2", entityType: "bill" },
          amount: 20.83
        }
      ]
    });
  });

  it.each<[string, Partial<Settlement>, Partial<LocalPaymentForPush>]>([
    [
      "reaches one minor unit above the cash",
      { appliedAmount: 50.84, sourceAmount: 50.83, fxGainLossAmount: 0.0099 },
      {}
    ],
    // 50.82 − 50.83 is −0.00999999999999801 in binary floating point.
    [
      "reaches one minor unit below the cash",
      { appliedAmount: 50.82, sourceAmount: 50.83, fxGainLossAmount: -0.0099 },
      {}
    ],
    [
      "is more than one minor unit",
      { appliedAmount: 50.85, sourceAmount: 50.83, fxGainLossAmount: 0.0099 },
      {}
    ],
    [
      "reaches one whole unit of a zero-decimal currency",
      { appliedAmount: 1001, sourceAmount: 1000, fxGainLossAmount: 0.4 },
      { currencyCode: "JPY", currencyDecimalPlaces: 0, totalAmount: 1000 }
    ],
    [
      "settles a foreign document",
      { ...residual, fxGainLossAmount: 0.0033, targetExchangeRate: 1.1 },
      {}
    ],
    [
      "is in a foreign currency",
      { ...residual, fxGainLossAmount: 0.0033 },
      { exchangeRate: 1.2 }
    ],
    [
      "books an exchange difference of one minor unit",
      { ...residual, fxGainLossAmount: 0.01 },
      {}
    ],
    [
      "also takes a discount",
      { ...residual, fxGainLossAmount: 0.0033, discountAmount: 5 },
      {}
    ],
    [
      "also writes part off",
      { ...residual, fxGainLossAmount: 0.0033, writeOffAmount: 5 },
      {}
    ],
    [
      "spends an earlier credit",
      {
        ...residual,
        fxGainLossAmount: 0.0033,
        sourcePaymentId: "prior-credit"
      },
      {}
    ],
    [
      "has a zero principal",
      { appliedAmount: 0.0033, sourceAmount: 0, fxGainLossAmount: 0.0033 },
      {}
    ],
    [
      "has no applied amount",
      { appliedAmount: Number.NaN, sourceAmount: 50.83, fxGainLossAmount: 0 },
      {}
    ],
    [
      "has no exchange difference amount",
      { ...residual, fxGainLossAmount: Number.NaN },
      {}
    ],
    [
      "has no principal",
      {
        appliedAmount: 50.8333,
        sourceAmount: Number.NaN,
        fxGainLossAmount: 0.0033
      },
      {}
    ],
    [
      "is in a currency with no configured decimals",
      { ...residual, fxGainLossAmount: 0.0033 },
      { currencyDecimalPlaces: null }
    ],
    [
      "applies more principal than its cash",
      { ...residual, fxGainLossAmount: 0.0033 },
      { totalAmount: 50.82 }
    ]
  ])("parks a payment with a rounding residual that %s", (_, row, payment) => {
    expect(plan([row], payment)).toEqual({ skip: expect.any(String) });
  });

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
