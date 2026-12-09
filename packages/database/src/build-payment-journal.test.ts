// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION,
  CUSTOMER_DEPOSIT_DESCRIPTION,
  SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION,
  SUPPLIER_PREPAYMENT_DESCRIPTION
} from "./accounting-posting.ts";
import {
  buildPaymentJournal,
  type PaymentJournalApplicationInput
} from "./build-payment-journal.ts";
import { round } from "./precision.ts";

type Input = Parameters<typeof buildPaymentJournal>[0];
type AccountClass = "Asset" | "Liability" | "Equity" | "Expense" | "Revenue";

const base = (overrides: Partial<Input> = {}): Input => ({
  paymentId: "payment",
  companyId: "company",
  isAR: true,
  cashIn: true,
  totalAmount: 0,
  exchangeRate: 1,
  bankAccount: "bank",
  journalLineReference: "reference",
  applications: [],
  newOnAccountBase: 0,
  currencyDecimals: 2,
  accounts: {
    controlAccountId: "today-control",
    discountAccountId: "discount",
    writeOffAccountId: "writeoff",
    fxGainAccountId: "fxgain",
    fxLossAccountId: "fxloss",
    // The seeded Rounding Account (7050) is an Expense account.
    roundingAccountId: "rounding",
    roundingAccountClass: "Expense"
  },
  ...overrides
});

const amountOf = (
  result: ReturnType<typeof buildPaymentJournal>,
  accountId: string
) => result.lines.find((line) => line.accountId === accountId)?.amount;

// Decode storage independently by account class: a natural-signed sum or the
// builder's own running total cannot prove GL balance once a liability is in
// the entry.
const decodedDebitTotal = (
  result: ReturnType<typeof buildPaymentJournal>,
  classes: Record<string, AccountClass>
) =>
  round(
    result.lines.reduce((sum, line) => {
      const accountClass = classes[line.accountId];
      if (!accountClass)
        throw new Error(`Unexpected account ${line.accountId}`);
      return (
        sum +
        (accountClass === "Asset" || accountClass === "Expense"
          ? line.amount
          : -line.amount)
      );
    }, 0)
  );

it.each([true, false])(
  "multiple target rates preserve per-invoice relief, signed FX and GL balance (isAR=%s)",
  (isAR) => {
    // Document cash 88 + 55 is worth base 143 at the payment's rate of 1.
    // Target A: 88 / 1.1 = 80 principal + 15 discount + 5 write-off = 100.
    // Target B: 55 / 0.8 = 68.75 principal + 3 discount + 2 write-off = 73.75.
    // AR realizes +8 and -13.75 (net loss 5.75); AP has the opposite.
    const target = (id: string) => ({
      targetSalesInvoiceId: isAR ? id : null,
      targetPurchaseInvoiceId: isAR ? null : id,
      targetControlAccountId: `control-${id}`,
      sourceExchangeRate: 1,
      sourcePaymentId: null
    });
    const applications: PaymentJournalApplicationInput[] = [
      {
        ...target("a"),
        targetExchangeRate: 1.1,
        sourceAmount: 88,
        appliedAmount: 80,
        discountAmount: 15,
        writeOffAmount: 5,
        fxGainLossAmount: isAR ? 8 : -8
      },
      {
        ...target("b"),
        targetExchangeRate: 0.8,
        sourceAmount: 55,
        appliedAmount: 68.75,
        discountAmount: 3,
        writeOffAmount: 2,
        fxGainLossAmount: isAR ? -13.75 : 13.75
      }
    ];
    const result = buildPaymentJournal(
      base({ isAR, cashIn: isAR, totalAmount: 143, applications })
    );

    const linesFor = (id: string) =>
      result.lines
        .filter((line) => line.documentLineReference === id)
        .map((line) => [line.accountId, line.amount]);
    // Natural-balance storage decreases both AR assets and AP liabilities;
    // each invoice is relieved on its ORIGINAL control account.
    expect(linesFor("a")).toEqual(
      expect.arrayContaining([
        ["control-a", -100],
        ["discount", isAR ? 15 : -15],
        ["writeoff", 5]
      ])
    );
    expect(linesFor("b")).toEqual(
      expect.arrayContaining([
        ["control-b", -73.75],
        ["discount", isAR ? 3 : -3],
        ["writeoff", 2]
      ])
    );
    expect(amountOf(result, "bank")).toEqual(isAR ? 143 : -143);
    expect(result.totalFxImpact).toEqual(isAR ? -5.75 : 5.75);
    expect(amountOf(result, isAR ? "fxloss" : "fxgain")).toEqual(5.75);
    expect(amountOf(result, "today-control")).toBeUndefined();

    const control = isAR ? "Asset" : "Liability";
    expect(
      decodedDebitTotal(result, {
        bank: "Asset",
        "control-a": control,
        "control-b": control,
        discount: "Expense",
        writeoff: isAR ? "Expense" : "Revenue",
        fxgain: "Revenue",
        fxloss: "Expense"
      })
    ).toEqual(0);
    expect(result.signedDebitTotal).toEqual(0);
  }
);

// A customer DEPOSIT — a Receipt referencing a sales order or rental agreement
// — is the customer's money held against that document. Its unapplied cash is
// a liability on the prepayment account (2110), never on-account receivable
// credit; applying it later releases 2110 against the invoice; and a
// Disbursement carrying the same reference refunds it from 2110.
const depositClasses: Record<string, AccountClass> = {
  bank: "Asset",
  prepayment: "Liability",
  "original-control": "Asset",
  "today-control": "Asset"
};

it("deposit receipt holds its unapplied cash on the prepayment account, not receivables", () => {
  const result = buildPaymentJournal(
    base({
      totalAmount: 3000,
      newOnAccountBase: 3000,
      isDeposit: true,
      depositAccountId: "prepayment"
    })
  );
  expect(amountOf(result, "bank")).toEqual(3000);
  // A credit to a liability is stored positive: 3,000 owed back to the customer.
  expect(
    result.lines.find((line) => line.accountId === "prepayment")
  ).toMatchObject({ amount: 3000, description: CUSTOMER_DEPOSIT_DESCRIPTION });
  expect(amountOf(result, "today-control")).toBeUndefined();
  expect(decodedDebitTotal(result, depositClasses)).toEqual(0);
  expect(result.signedDebitTotal).toEqual(0);
});

it("applying a deposit to an invoice releases the prepayment account against receivables", () => {
  // A zero-cash receipt funded by the posted deposit (sourcePaymentId), with
  // the source marked as a deposit on the prepayment account.
  const result = buildPaymentJournal(
    base({
      paymentId: "application",
      applications: [
        {
          targetSalesInvoiceId: "invoice",
          targetControlAccountId: "original-control",
          sourcePaymentId: "deposit",
          sourceControlAccountId: "prepayment",
          sourceIsDeposit: true,
          sourceAmount: 500,
          appliedAmount: 500,
          discountAmount: 0,
          writeOffAmount: 0,
          targetExchangeRate: 1,
          sourceExchangeRate: 1,
          fxGainLossAmount: 0
        }
      ],
      isDeposit: false,
      depositAccountId: "prepayment"
    })
  );
  // A debit to a liability is stored negative: 500 less owed back.
  expect(
    result.lines.find((line) => line.accountId === "prepayment")
  ).toMatchObject({
    amount: -500,
    description: CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION
  });
  expect(amountOf(result, "original-control")).toEqual(-500);
  expect(amountOf(result, "bank")).toBeUndefined();
  expect(amountOf(result, "today-control")).toBeUndefined();
  expect(decodedDebitTotal(result, depositClasses)).toEqual(0);
  expect(result.signedDebitTotal).toEqual(0);
});

it("a receipt without a document reference keeps its remainder on receivables", () => {
  const result = buildPaymentJournal(
    base({
      totalAmount: 3000,
      newOnAccountBase: 3000,
      isDeposit: false,
      depositAccountId: "prepayment"
    })
  );
  expect(amountOf(result, "today-control")).toEqual(-3000);
  expect(amountOf(result, "prepayment")).toBeUndefined();
  expect(decodedDebitTotal(result, depositClasses)).toEqual(0);
});

it("a deposit refuses to post without a prepayment account", () => {
  expect(() =>
    buildPaymentJournal(
      base({
        totalAmount: 3000,
        newOnAccountBase: 3000,
        isDeposit: true,
        depositAccountId: null
      })
    )
  ).toThrow(CUSTOMER_DEPOSIT_DESCRIPTION);
});

// A SUPPLIER PREPAYMENT — a Disbursement referencing a purchase order — is
// our money held by the supplier against that order: an ASSET on the supplier
// prepayment account (1150), never an on-account debit inside payables.
// Applying it later releases 1150 against the invoice's AP; a Receipt carrying
// the same reference refunds it from 1150.
const prepaymentClasses: Record<string, AccountClass> = {
  bank: "Asset",
  prepayment: "Asset",
  "original-control": "Liability",
  "today-control": "Liability"
};

it("supplier prepayment holds its unapplied cash on the prepayment asset, not payables", () => {
  const result = buildPaymentJournal(
    base({
      isAR: false,
      cashIn: false,
      totalAmount: 3000,
      newOnAccountBase: 3000,
      isDeposit: true,
      depositAccountId: "prepayment"
    })
  );
  expect(amountOf(result, "bank")).toEqual(-3000);
  // A debit to an asset is stored positive: 3,000 owed to us in goods.
  expect(
    result.lines.find((line) => line.accountId === "prepayment")
  ).toMatchObject({
    amount: 3000,
    description: SUPPLIER_PREPAYMENT_DESCRIPTION
  });
  expect(amountOf(result, "today-control")).toBeUndefined();
  expect(decodedDebitTotal(result, prepaymentClasses)).toEqual(0);
  expect(result.signedDebitTotal).toEqual(0);
});

it("applying a supplier prepayment to a purchase invoice releases the asset against payables", () => {
  const result = buildPaymentJournal(
    base({
      isAR: false,
      cashIn: false,
      paymentId: "application",
      applications: [
        {
          targetPurchaseInvoiceId: "invoice",
          targetControlAccountId: "original-control",
          sourcePaymentId: "prepayment-payment",
          sourceControlAccountId: "prepayment",
          sourceIsDeposit: true,
          sourceAmount: 500,
          appliedAmount: 500,
          discountAmount: 0,
          writeOffAmount: 0,
          targetExchangeRate: 1,
          sourceExchangeRate: 1,
          fxGainLossAmount: 0
        }
      ],
      isDeposit: false,
      depositAccountId: "prepayment"
    })
  );
  // A credit to an asset is stored negative: 500 less owed to us.
  expect(
    result.lines.find((line) => line.accountId === "prepayment")
  ).toMatchObject({
    amount: -500,
    description: SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION
  });
  // A debit to a liability is stored negative: 500 less owed to the supplier.
  expect(amountOf(result, "original-control")).toEqual(-500);
  expect(amountOf(result, "bank")).toBeUndefined();
  expect(decodedDebitTotal(result, prepaymentClasses)).toEqual(0);
  expect(result.signedDebitTotal).toEqual(0);
});

it("a supplier disbursement without a purchase order keeps its remainder on payables", () => {
  const result = buildPaymentJournal(
    base({
      isAR: false,
      cashIn: false,
      totalAmount: 3000,
      newOnAccountBase: 3000,
      isDeposit: false,
      depositAccountId: "prepayment"
    })
  );
  // A debit to a liability is stored negative.
  expect(amountOf(result, "today-control")).toEqual(-3000);
  expect(amountOf(result, "prepayment")).toBeUndefined();
  expect(decodedDebitTotal(result, prepaymentClasses)).toEqual(0);
});

it.each([false, true])(
  "refunds original deposit carrying value and books only cash FX (isAR=%s)",
  (isAR) => {
    const result = buildPaymentJournal(
      base({
        isAR,
        cashIn: !isAR,
        totalAmount: 55,
        exchangeRate: 1.25,
        isDeposit: true,
        depositAccountId: "changed-default",
        applications: [
          {
            targetPaymentId: "advance",
            sourcePaymentId: "advance",
            sourceControlAccountId: "original-deposit",
            sourceIsDeposit: true,
            sourceAmount: 55,
            appliedAmount: 50,
            sourceExchangeRate: 1.1,
            targetExchangeRate: 1.1,
            discountAmount: 0,
            writeOffAmount: 0,
            fxGainLossAmount: 0
          }
        ]
      })
    );
    expect(amountOf(result, "bank")).toBe(isAR ? -44 : 44);
    expect(
      result.lines.find((line) => line.accountId === "original-deposit")
    ).toMatchObject({
      amount: -50,
      description: isAR
        ? CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION
        : SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION,
      documentLineReference: "advance"
    });
    expect(amountOf(result, "changed-default")).toBeUndefined();
    expect(result.totalFxImpact).toBe(isAR ? 6 : -6);
    expect(result.signedDebitTotal).toBe(0);
  }
);

it("reconstructs a legacy customer deposit refund without payment-target applications", () => {
  const result = buildPaymentJournal(
    base({
      isAR: true,
      cashIn: false,
      totalAmount: 110,
      exchangeRate: 1.1,
      newOnAccountBase: 100,
      isDeposit: true,
      depositAccountId: "prepayment",
      legacyCustomerDepositRefund: true
    })
  );
  expect(
    result.lines.map(({ accountId, amount, description }) => ({
      accountId,
      amount,
      description
    }))
  ).toEqual([
    { accountId: "bank", amount: -100, description: "Bank / Cash" },
    {
      accountId: "prepayment",
      amount: -100,
      description: CUSTOMER_DEPOSIT_DESCRIPTION
    }
  ]);
  expect(result.signedDebitTotal).toBe(0);
});

it("reconstructs a legacy customer deposit refund's memo application and remaining deposit debit", () => {
  const result = buildPaymentJournal(
    base({
      isAR: true,
      cashIn: false,
      totalAmount: 110,
      exchangeRate: 1.1,
      newOnAccountBase: 60,
      isDeposit: true,
      depositAccountId: "prepayment",
      legacyCustomerDepositRefund: true,
      applications: [
        {
          targetMemoId: "memo",
          sourcePaymentId: null,
          sourceAmount: 44,
          appliedAmount: 40,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.1,
          discountAmount: 0,
          writeOffAmount: 0,
          fxGainLossAmount: 0
        }
      ]
    })
  );
  expect(amountOf(result, "bank")).toBe(-100);
  expect(amountOf(result, "today-control")).toBe(40);
  expect(amountOf(result, "prepayment")).toBe(-60);
  expect(result.signedDebitTotal).toBe(0);
});

it.each([true, false])(
  "new unallocated deposit refunds remain strict (isAR=%s)",
  (isAR) => {
    expect(() =>
      buildPaymentJournal(
        base({
          isAR,
          cashIn: !isAR,
          totalAmount: 10,
          newOnAccountBase: 10,
          isDeposit: true,
          depositAccountId: "prepayment"
        })
      )
    ).toThrow();
  }
);

it("does not allow supplier refunds to opt into legacy customer reconstruction", () => {
  expect(() =>
    buildPaymentJournal(
      base({
        isAR: false,
        cashIn: true,
        totalAmount: 10,
        newOnAccountBase: 10,
        isDeposit: true,
        depositAccountId: "prepayment",
        legacyCustomerDepositRefund: true
      })
    )
  ).toThrow();
});

it("a supplier payment by credit card credits the card liability", () => {
  const result = buildPaymentJournal(
    base({
      isAR: false,
      cashIn: false,
      totalAmount: 100,
      bankAccountClass: "Liability",
      newOnAccountBase: 100
    })
  );
  // Natural-signed: a credit to a liability stores positive, the AP debit
  // negative.
  expect(amountOf(result, "bank")).toBe(100);
  expect(amountOf(result, "today-control")).toBe(-100);
  expect(
    decodedDebitTotal(result, {
      bank: "Liability",
      "today-control": "Liability"
    })
  ).toBe(0);
});

// An application at equal source and target rates realizes no exchange
// difference. What it stores as `fxGainLossAmount` is rounding: cash in whole
// cents against a carrying value with more decimals. It books to the
// Rounding Account; only a difference between two rates books to realized FX.
const linesOf = (result: ReturnType<typeof buildPaymentJournal>) =>
  result.lines.map(({ accountId, amount, description }) => [
    accountId,
    amount,
    description
  ]);

const settlement = (
  overrides: Partial<PaymentJournalApplicationInput>
): PaymentJournalApplicationInput => ({
  sourcePaymentId: null,
  sourceAmount: 0,
  appliedAmount: 0,
  discountAmount: 0,
  writeOffAmount: 0,
  sourceExchangeRate: 1,
  targetExchangeRate: 1,
  fxGainLossAmount: 0,
  ...overrides
});

// A base-currency purchase invoice of 30.00 + 20.8333 (a 4-decimal unit
// price) books payables at 50.8333 and shows 50.83. A 50.83 payment closes
// it: payables release 50.8333, the bank pays 50.83, and the 0.0033 left is
// a gain (AP: carrying 50.8333 − cash 50.83).
const supplierPayment = (overrides: Partial<Input> = {}): Input =>
  base({
    isAR: false,
    cashIn: false,
    totalAmount: 50.83,
    applications: [
      settlement({
        targetPurchaseInvoiceId: "invoice",
        sourceAmount: 50.83,
        appliedAmount: 50.8333,
        fxGainLossAmount: 0.0033
      })
    ],
    ...overrides
  });

it("a same-currency payment of a sub-cent payable credits the 0.0033 gain to the Rounding Account", () => {
  const result = buildPaymentJournal(supplierPayment());
  // Debit payables 50.8333; credit the bank 50.83 and Rounding 0.0033. A
  // debit to a liability and a credit to an asset or an expense store
  // negative.
  expect(linesOf(result)).toEqual([
    ["bank", -50.83, "Bank / Cash"],
    ["today-control", -50.8333, "Accounts Payable"],
    ["rounding", -0.0033, "Rounding"]
  ]);
  expect(result.totalFxImpact).toBe(0);
  expect(result.totalRoundingImpact).toBe(0.0033);
  expect(
    decodedDebitTotal(result, {
      bank: "Asset",
      "today-control": "Liability",
      rounding: "Expense"
    })
  ).toBe(0);
});

it("a same-currency receipt of a sub-cent receivable debits the 0.0033 loss to the Rounding Account", () => {
  // The sales mirror: receivables booked at 50.8333 and shown as 50.83. The
  // 50.83 receipt closes them, and the 0.0033 is a loss (AR: cash 50.83 −
  // carrying 50.8333).
  const result = buildPaymentJournal(
    base({
      totalAmount: 50.83,
      applications: [
        settlement({
          targetSalesInvoiceId: "invoice",
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: -0.0033
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["bank", 50.83, "Bank / Cash"],
    ["today-control", -50.8333, "Accounts Receivable"],
    ["rounding", 0.0033, "Rounding"]
  ]);
  expect(result.totalFxImpact).toBe(0);
  expect(result.totalRoundingImpact).toBe(-0.0033);
  expect(
    decodedDebitTotal(result, {
      bank: "Asset",
      "today-control": "Asset",
      rounding: "Expense"
    })
  ).toBe(0);
});

it("the Rounding line is stored by its account's class, so a Revenue account takes the same credit as positive", () => {
  const result = buildPaymentJournal(
    supplierPayment({
      accounts: {
        ...base().accounts,
        roundingAccountClass: "Revenue"
      }
    })
  );
  expect(result.lines.find((line) => line.accountId === "rounding")).toEqual(
    expect.objectContaining({ amount: 0.0033, description: "Rounding" })
  );
  expect(
    decodedDebitTotal(result, {
      bank: "Asset",
      "today-control": "Liability",
      rounding: "Revenue"
    })
  ).toBe(0);
});

it("an application between two rates books its difference to realized FX and no Rounding line", () => {
  // Invoice 110 EUR at 1.1 carries base 100. A 110 EUR receipt at 1.2 is base
  // 91.66667: an 8.33333 exchange loss.
  const result = buildPaymentJournal(
    base({
      totalAmount: 110,
      exchangeRate: 1.2,
      applications: [
        settlement({
          targetSalesInvoiceId: "invoice",
          sourceAmount: 110,
          appliedAmount: 100,
          sourceExchangeRate: 1.2,
          targetExchangeRate: 1.1,
          fxGainLossAmount: -8.33333
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["bank", 91.66667, "Bank / Cash"],
    ["today-control", -100, "Accounts Receivable"],
    ["fxloss", 8.33333, "Realized FX Loss"]
  ]);
  expect(result.totalFxImpact).toBe(-8.33333);
  expect(result.totalRoundingImpact).toBe(0);
});

it("one payment books the rounding of its equal-rate application and the FX of its other application apart", () => {
  // A 160.83 EUR receipt at 1.2 (base 134.025) pays two EUR invoices:
  // - A, at 1.2: lines of 50.83333 EUR carry base 42.36111 and show 50.83.
  //   Its 50.83 is base 42.35833, so 0.00278 is a rounding loss.
  // - B, at 1.1: 110 EUR carries base 100. Its 110 is base 91.66667, so
  //   8.33333 is an exchange loss.
  const result = buildPaymentJournal(
    base({
      totalAmount: 160.83,
      exchangeRate: 1.2,
      applications: [
        settlement({
          targetSalesInvoiceId: "a",
          sourceAmount: 50.83,
          appliedAmount: 42.36111,
          sourceExchangeRate: 1.2,
          targetExchangeRate: 1.2,
          fxGainLossAmount: -0.00278
        }),
        settlement({
          targetSalesInvoiceId: "b",
          sourceAmount: 110,
          appliedAmount: 100,
          sourceExchangeRate: 1.2,
          targetExchangeRate: 1.1,
          fxGainLossAmount: -8.33333
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["bank", 134.025, "Bank / Cash"],
    ["today-control", -42.36111, "Accounts Receivable"],
    ["today-control", -100, "Accounts Receivable"],
    ["fxloss", 8.33333, "Realized FX Loss"],
    ["rounding", 0.00278, "Rounding"]
  ]);
  expect(result.totalFxImpact).toBe(-8.33333);
  expect(result.totalRoundingImpact).toBe(-0.00278);
  expect(
    decodedDebitTotal(result, {
      bank: "Asset",
      "today-control": "Asset",
      fxloss: "Expense",
      rounding: "Expense"
    })
  ).toBe(0);
});

it("a foreign-currency payment at the invoice's own rate books its residual to Rounding, not FX", () => {
  // Lines of 50.83333 EUR at 1.1 carry base 46.21212 and show 50.83. A 50.83
  // EUR payment at the same 1.1 is base 46.20909: a 0.00303 rounding gain.
  const result = buildPaymentJournal(
    supplierPayment({
      exchangeRate: 1.1,
      applications: [
        settlement({
          targetPurchaseInvoiceId: "invoice",
          sourceAmount: 50.83,
          appliedAmount: 46.21212,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.1,
          fxGainLossAmount: 0.00303
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["bank", -46.20909, "Bank / Cash"],
    ["today-control", -46.21212, "Accounts Payable"],
    ["rounding", -0.00303, "Rounding"]
  ]);
  expect(result.totalFxImpact).toBe(0);
  expect(result.totalRoundingImpact).toBe(0.00303);
});

it("a prior credit at the invoice's own rate books its residual to Rounding", () => {
  // A 50.83 on-account credit, base 50.83, closes a receivable of 50.8333.
  const result = buildPaymentJournal(
    base({
      applications: [
        settlement({
          targetSalesInvoiceId: "invoice",
          sourcePaymentId: "prior",
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: -0.0033
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["today-control", -50.8333, "Accounts Receivable"],
    ["today-control", 50.83, "Accounts Receivable (credit applied)"],
    ["rounding", 0.0033, "Rounding"]
  ]);
  expect(result.totalFxImpact).toBe(0);
  expect(
    decodedDebitTotal(result, { "today-control": "Asset", rounding: "Expense" })
  ).toBe(0);
});

it.each([
  // Payables of 50.8333 and 20.8283 show 50.83 and 20.83: gains of 0.0033
  // and −0.0017 net to one 0.0016 line.
  [20.8283, -0.0017, [["rounding", -0.0016, "Rounding"]], 0.0016],
  // 20.8267 leaves −0.0033 and cancels the first exactly: no line.
  [20.8267, -0.0033, [], 0]
] as const)(
  "the rounding of two equal-rate applications nets to one line (second payable %s)",
  (secondApplied, secondResidual, roundingLines, net) => {
    const result = buildPaymentJournal(
      supplierPayment({
        totalAmount: 71.66,
        applications: [
          settlement({
            targetPurchaseInvoiceId: "a",
            sourceAmount: 50.83,
            appliedAmount: 50.8333,
            fxGainLossAmount: 0.0033
          }),
          settlement({
            targetPurchaseInvoiceId: "b",
            sourceAmount: 20.83,
            appliedAmount: secondApplied,
            fxGainLossAmount: secondResidual
          })
        ]
      })
    );
    expect(linesOf(result)).toEqual([
      ["bank", -71.66, "Bank / Cash"],
      ["today-control", -50.8333, "Accounts Payable"],
      ["today-control", -secondApplied, "Accounts Payable"],
      ...roundingLines
    ]);
    expect(result.totalRoundingImpact).toBe(net);
    expect(result.totalFxImpact).toBe(0);
    expect(result.signedDebitTotal).toBeCloseTo(0, 9);
  }
);

it("a payment that leaves no rounding difference books no Rounding line and needs no Rounding Account", () => {
  const result = buildPaymentJournal(
    supplierPayment({
      accounts: { ...base().accounts, roundingAccountId: null },
      applications: [
        settlement({
          targetPurchaseInvoiceId: "invoice",
          sourceAmount: 50.83,
          appliedAmount: 50.83
        })
      ]
    })
  );
  expect(linesOf(result)).toEqual([
    ["bank", -50.83, "Bank / Cash"],
    ["today-control", -50.83, "Accounts Payable"]
  ]);
  expect(result.totalRoundingImpact).toBe(0);
});

it("a rounding difference with no Rounding Account refuses to build", () => {
  expect(() =>
    buildPaymentJournal(
      supplierPayment({
        accounts: { ...base().accounts, roundingAccountId: null }
      })
    )
  ).toThrow("Set a Rounding Account in the account defaults first.");
});

it("a rounding difference on an account with no class refuses to build", () => {
  expect(() =>
    buildPaymentJournal(
      supplierPayment({
        accounts: { ...base().accounts, roundingAccountClass: null }
      })
    )
  ).toThrow(
    "Set an account of this company group as the Rounding Account in Account Defaults."
  );
});

// A company may set one account as both realized FX defaults. Its FX lines
// are stored by that account's class, so the ledger reads each on its side.
it.each([
  // 110 EUR at 1.0 is base 110 against base 100 at 1.1: a gain of 10,
  // credited to an Expense account, which stores negative.
  ["Expense", 1, 10, -10, "Realized FX Gain"],
  // 110 EUR at 1.2 is base 91.66667 against base 100: a loss of 8.33333,
  // debited to a Revenue account, which stores negative.
  ["Revenue", 1.2, -8.33333, -8.33333, "Realized FX Loss"]
] as const)(
  "an FX line on one account set as both FX defaults is stored by its class (%s)",
  (fxClass, rate, fx, stored, description) => {
    const result = buildPaymentJournal(
      base({
        totalAmount: 110,
        exchangeRate: rate,
        accounts: {
          ...base().accounts,
          fxGainAccountId: "fxshared",
          fxLossAccountId: "fxshared",
          fxGainAccountClass: fxClass,
          fxLossAccountClass: fxClass
        },
        applications: [
          settlement({
            targetSalesInvoiceId: "invoice",
            sourceAmount: 110,
            appliedAmount: 100,
            sourceExchangeRate: rate,
            targetExchangeRate: 1.1,
            fxGainLossAmount: fx
          })
        ]
      })
    );
    expect(result.lines.find((line) => line.accountId === "fxshared")).toEqual(
      expect.objectContaining({ amount: stored, description })
    );
    expect(
      decodedDebitTotal(result, {
        bank: "Asset",
        "today-control": "Asset",
        fxshared: fxClass
      })
    ).toBe(0);
  }
);

// Rates are foreign units per base unit, so a weak base currency has tiny
// rates. Two rates that differ by less than a rounding tolerance are still a
// rate change, and their difference is FX.
it.each([
  // 10,000 USD at 0.00072 carries base 13,888,888.88889. Paid at 0.0007205
  // it is base 13,879,250.52047: a loss of 9,638.36842.
  [10000, 0.0007205, 0.00072, 13888888.88889, 13879250.52047, -9638.36842],
  // 100,000 USD at 0.00004 carries base 2,500,000,000. Paid at 0.0000408 it
  // is base 2,450,980,392.15686: a loss of 49,019,607.84314.
  [100000, 0.0000408, 0.00004, 2500000000, 2450980392.15686, -49019607.84314]
] as const)(
  "a receipt of %s at a tiny rate that moved books its difference to realized FX",
  (cash, paymentRate, invoiceRate, carrying, cashBase, fx) => {
    const result = buildPaymentJournal(
      base({
        totalAmount: cash,
        exchangeRate: paymentRate,
        applications: [
          settlement({
            targetSalesInvoiceId: "invoice",
            sourceAmount: cash,
            appliedAmount: carrying,
            sourceExchangeRate: paymentRate,
            targetExchangeRate: invoiceRate,
            fxGainLossAmount: fx
          })
        ]
      })
    );
    expect(linesOf(result)).toEqual([
      ["bank", cashBase, "Bank / Cash"],
      ["today-control", -carrying, "Accounts Receivable"],
      ["fxloss", -fx, "Realized FX Loss"]
    ]);
    expect(result.totalRoundingImpact).toBe(0);
  }
);

// At equal rates, rounding is at most half a minor unit of the document
// currency at that rate, plus one base step for the conversions' own
// rounding. A larger difference at equal rates is no rounding: it keeps the
// FX treatment.
it.each([
  // A payable of 50.825 shows 50.83 (half up). Paying 50.83 leaves 0.005,
  // half a cent: a loss.
  [1, 50.83, 50.825, -0.005],
  // A carrying 0.05 at 1.1 shows 0.06 EUR (0.055, half up). 0.06 EUR at 1.1
  // is base 0.05455: a 0.00455 loss, past half a cent at 1.1 (0.0045454) by
  // the cash's own rounding to five places.
  [1.1, 0.06, 0.05, -0.00455]
] as const)(
  "an equal-rate difference within half a minor unit at rate %s is rounding",
  (rate, cash, carrying, residual) => {
    const result = buildPaymentJournal(
      supplierPayment({
        totalAmount: cash,
        exchangeRate: rate,
        applications: [
          settlement({
            targetPurchaseInvoiceId: "invoice",
            sourceAmount: cash,
            appliedAmount: carrying,
            sourceExchangeRate: rate,
            targetExchangeRate: rate,
            fxGainLossAmount: residual
          })
        ]
      })
    );
    expect(result.totalRoundingImpact).toBe(residual);
    expect(result.totalFxImpact).toBe(0);
  }
);

it.each([
  // 100.83 EUR at 1.1 is base 91.66364 against a carrying value of 100.
  [true, 1.1, 100.83, 100, -8.33636],
  // Just past half a cent plus one base step at rate 1.
  [false, 1, 50.83, 50.83502, 0.00502]
] as const)(
  "an equal-rate difference past half a minor unit keeps the FX treatment (AR %s, rate %s)",
  (isAR, rate, cash, carrying, difference) => {
    const result = buildPaymentJournal(
      base({
        isAR,
        cashIn: isAR,
        totalAmount: cash,
        exchangeRate: rate,
        applications: [
          settlement({
            targetSalesInvoiceId: isAR ? "invoice" : null,
            targetPurchaseInvoiceId: isAR ? null : "invoice",
            sourceAmount: cash,
            appliedAmount: carrying,
            sourceExchangeRate: rate,
            targetExchangeRate: rate,
            fxGainLossAmount: difference
          })
        ]
      })
    );
    expect(result.totalFxImpact).toBe(difference);
    expect(result.totalRoundingImpact).toBe(0);
    expect(result.lines.some((line) => line.description === "Rounding")).toBe(
      false
    );
  }
);

// Every payment shape that releases a carrying value can leave an equal-rate
// residual. Each books it to Rounding, and each balances. Carrying 50.8333
// against cash 50.83 at rate 1 throughout.
it.each<{
  name: string;
  input: Partial<Input>;
  lines: [string, number, string][];
  classes: Record<string, AccountClass>;
}>([
  {
    name: "an AR refund of a credit memo",
    input: {
      isAR: true,
      cashIn: false,
      totalAmount: 50.83,
      applications: [
        settlement({
          targetMemoId: "memo",
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: 0.0033
        })
      ]
    },
    lines: [
      ["bank", -50.83, "Bank / Cash"],
      ["today-control", 50.8333, "Accounts Receivable"],
      ["rounding", -0.0033, "Rounding"]
    ],
    classes: { bank: "Asset", "today-control": "Asset" }
  },
  {
    name: "an AP refund of a debit memo",
    input: {
      isAR: false,
      cashIn: true,
      totalAmount: 50.83,
      applications: [
        settlement({
          targetMemoId: "memo",
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: -0.0033
        })
      ]
    },
    lines: [
      ["bank", 50.83, "Bank / Cash"],
      ["today-control", 50.8333, "Accounts Payable"],
      ["rounding", 0.0033, "Rounding"]
    ],
    classes: { bank: "Asset", "today-control": "Liability" }
  },
  {
    name: "a reimbursement payout",
    input: {
      isAR: false,
      isReimbursement: true,
      cashIn: false,
      totalAmount: 50.83,
      applications: [
        settlement({
          targetReimbursementId: "reimbursement",
          targetControlAccountId: "employee-payable",
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: 0.0033
        })
      ]
    },
    lines: [
      ["bank", -50.83, "Bank / Cash"],
      ["employee-payable", -50.8333, "Employee Reimbursements Payable"],
      ["rounding", -0.0033, "Rounding"]
    ],
    classes: { bank: "Asset", "employee-payable": "Liability" }
  },
  {
    name: "an AR deposit applied to an invoice",
    input: {
      isAR: true,
      cashIn: true,
      applications: [
        settlement({
          targetSalesInvoiceId: "invoice",
          sourcePaymentId: "deposit",
          sourceControlAccountId: "prepayment",
          sourceIsDeposit: true,
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: -0.0033
        })
      ]
    },
    lines: [
      ["today-control", -50.8333, "Accounts Receivable"],
      ["prepayment", -50.83, CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION],
      ["rounding", 0.0033, "Rounding"]
    ],
    classes: { "today-control": "Asset", prepayment: "Liability" }
  },
  {
    name: "an AP prepayment applied to a purchase invoice",
    input: {
      isAR: false,
      cashIn: false,
      applications: [
        settlement({
          targetPurchaseInvoiceId: "invoice",
          sourcePaymentId: "prepayment-payment",
          sourceControlAccountId: "prepayment",
          sourceIsDeposit: true,
          sourceAmount: 50.83,
          appliedAmount: 50.8333,
          fxGainLossAmount: 0.0033
        })
      ]
    },
    lines: [
      ["today-control", -50.8333, "Accounts Payable"],
      ["prepayment", -50.83, SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION],
      ["rounding", -0.0033, "Rounding"]
    ],
    classes: { "today-control": "Liability", prepayment: "Asset" }
  }
])(
  "$name books its equal-rate residual to Rounding and balances",
  ({ input, lines, classes }) => {
    const result = buildPaymentJournal(base(input));
    expect(linesOf(result)).toEqual(lines);
    expect(result.totalFxImpact).toBe(0);
    expect(decodedDebitTotal(result, { ...classes, rounding: "Expense" })).toBe(
      0
    );
  }
);

// An imported chart can make its rounding account a balance-sheet account.
// The builder signs the line by the account's class, so it still balances.
it.each([
  ["Asset", -0.0033],
  ["Liability", 0.0033],
  ["Equity", 0.0033]
] as const)(
  "a Rounding line on a %s account is stored by its class and balances",
  (roundingClass, stored) => {
    const result = buildPaymentJournal(
      supplierPayment({
        accounts: { ...base().accounts, roundingAccountClass: roundingClass }
      })
    );
    expect(result.lines.find((line) => line.accountId === "rounding")).toEqual(
      expect.objectContaining({ amount: stored, description: "Rounding" })
    );
    expect(
      decodedDebitTotal(result, {
        bank: "Asset",
        "today-control": "Liability",
        rounding: roundingClass
      })
    ).toBe(0);
  }
);
