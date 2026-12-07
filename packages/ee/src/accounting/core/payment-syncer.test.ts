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
        settlements: [
          { key: "pay_1", target, amount: 100, discount: 0, writeOff: 0 }
        ]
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
          amount: 100,
          discount: 0,
          writeOff: 0
        },
        {
          key: "pay_1:pinv-2",
          target: { id: "pinv-2", entityType: "bill" },
          amount: 40,
          discount: 0,
          writeOff: 0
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

  // A provider that sends adjustments closes the document in full: cash 95
  // plus a 3 discount and a 2 write-off settle a 100 bill.
  it("carries a settlement's discount and write-off to a provider that sends them", () => {
    expect(
      planPaymentPush(
        "pay_1",
        {
          status: "Posted",
          paymentType: "Disbursement",
          bankAccount: "bank-1",
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount: 95,
          paidDate: "2026-08-07",
          reference: "PAY-1",
          settlements: [
            {
              ...settlement,
              appliedAmount: 95,
              sourceAmount: 95,
              discountAmount: 3,
              writeOffAmount: 2
            }
          ]
        },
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
