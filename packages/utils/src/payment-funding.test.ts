// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toBaseAmount } from "@carbon/database/accounting-currency";
import { round } from "@carbon/database/precision";
import { expect, it } from "vitest";
import {
  allocateDepositRefund,
  allocatePaymentFunding,
  depositScopeMessage,
  type FundingApplication,
  type FundingRequest,
  type FundingSource,
  fundableDocumentAmounts,
  fundingScopeOf,
  invoiceRemainingAmounts,
  isEffectiveSettlement,
  reduceInvoiceSettlements,
  remainingFundingSources,
  reserveLegacyDepositRefunds
} from "./payment-funding";

const source = (
  paymentId: string,
  remainingDocument: number,
  exchangeRate = 1,
  overrides: Partial<FundingSource> = {}
): FundingSource => ({
  paymentId,
  postingDate: "2026-09-07",
  exchangeRate,
  remainingDocument,
  remainingBase: toBaseAmount(remainingDocument, exchangeRate),
  ...overrides
});

const request = (
  targetId: string,
  principal: number,
  exchangeRate = 1,
  overrides: Partial<FundingRequest> = {}
): FundingRequest => ({
  targetId,
  targetExchangeRate: exchangeRate,
  remainingDocument: principal,
  remainingBase: toBaseAmount(principal, exchangeRate),
  requestedDocumentPrincipal: principal,
  discountAmount: 0,
  writeOffAmount: 0,
  ...overrides
});

const allocate = (
  currentPayment: FundingSource,
  requests: FundingRequest[],
  overrides: Partial<Parameters<typeof allocatePaymentFunding>[0]> = {}
) =>
  allocatePaymentFunding({
    currentPayment,
    priorSources: [],
    requests,
    currencyDecimals: 2,
    isAR: true,
    ...overrides
  });

function firstApplication(applications: FundingApplication[]) {
  expect(applications.length > 0).toEqual(true);
  return applications[0]!;
}

for (const [paymentRate, arFx] of [
  [1, 10],
  [1.25, -12]
] as const) {
  for (const isAR of [true, false]) {
    it(`110 application with source rate${paymentRate}, ${isAR ? "AR" : "AP"} records correct signed FX`, () => {
      const result = allocate(
        source("current", 110, paymentRate),
        [request("invoice", 110, 1.1)],
        { isAR }
      );
      const row = firstApplication(result.applications);
      expect(row.appliedAmount).toEqual(100);
      expect(row.sourceAmount).toEqual(110);
      expect(row.fxGainLossAmount).toEqual(isAR ? arFx : -arFx);
      expect(result.newOnAccountDocument).toEqual(0);
    });
  }
}

it("discount and write-off remain target base and do not consume cash", () => {
  const result = allocate(source("current", 88), [
    request("invoice", 88, 1.1, {
      remainingDocument: 110,
      remainingBase: 100,
      discountAmount: 10
    })
  ]);
  const row = firstApplication(result.applications);
  expect(row.appliedAmount).toEqual(80);
  expect(row.discountAmount).toEqual(10);
  expect(row.sourceAmount).toEqual(88);
  expect(row.fxGainLossAmount).toEqual(8);
  expect(100 - row.appliedAmount - row.discountAmount).toEqual(10);
  const writtenOff = allocate(
    source("current", 88),
    [
      request("invoice", 88, 1.1, {
        remainingDocument: 110,
        remainingBase: 100,
        writeOffAmount: 10
      })
    ],
    { isAR: false }
  );
  expect(firstApplication(writtenOff.applications).writeOffAmount).toEqual(10);
  expect(firstApplication(writtenOff.applications).fxGainLossAmount).toEqual(
    -8
  );
});

it("mixed cash and two prior rates assign discount/write-off exactly once", () => {
  const result = allocate(
    source("current", 22, 1.1),
    [
      request("invoice", 88, 1.1, {
        remainingDocument: 110,
        remainingBase: 100,
        discountAmount: 10,
        writeOffAmount: 10
      })
    ],
    {
      priorSources: [
        source("older", 33, 1),
        source("newer", 33, 1.5, { postingDate: "2026-09-08" })
      ]
    }
  );
  expect(
    result.applications.map((row) => [
      row.sourceAmount,
      row.appliedAmount,
      row.discountAmount,
      row.writeOffAmount,
      row.fxGainLossAmount
    ])
  ).toEqual([
    [22, 20, 10, 10, 0],
    [33, 30, 0, 0, 3],
    [33, 30, 0, 0, -8]
  ]);
  expect(
    result.applications.reduce(
      (sum, row) =>
        sum + row.appliedAmount + row.discountAmount + row.writeOffAmount,
      0
    )
  ).toEqual(100);
  expect(result.newOnAccountDocument).toEqual(0);
});

it("discount-only rows need no funding source and never create FX", () => {
  const result = allocate(source("current", 0, 1.5), [
    request("invoice", 0, 1.1, {
      remainingDocument: 11,
      remainingBase: 10,
      discountAmount: 8,
      writeOffAmount: 2
    })
  ]);
  expect(firstApplication(result.applications)).toEqual({
    targetId: "invoice",
    sourcePaymentId: null,
    sourceAmount: 0,
    sourceExchangeRate: 1.5,
    targetExchangeRate: 1.1,
    appliedAmount: 0,
    discountAmount: 8,
    writeOffAmount: 2,
    fxGainLossAmount: 0
  });
});

it("repeated cent allocations consume160.01 exactly without floating residuals", () => {
  let credit = source("credit", 160.01, 16000);
  const principal = [53.33, 53.33, 53.35];
  const allocated: FundingApplication[] = [];
  for (const [index, amount] of principal.entries()) {
    const result = allocate(
      source(`owner-${index}`, 0),
      [
        request("invoice", amount, 16000, {
          remainingDocument: credit.remainingDocument,
          remainingBase: credit.remainingBase
        })
      ],
      { priorSources: [credit] }
    );
    allocated.push(...result.applications);
    const remainder = result.sourceRemainders.find(
      (row) => row.paymentId === credit.paymentId
    )!;
    credit = { ...credit, ...remainder };
  }
  expect(credit.remainingDocument).toEqual(0);
  expect(credit.remainingBase).toEqual(0);
  expect(
    round(
      allocated.reduce((sum, row) => sum + row.sourceAmount, 0),
      2
    )
  ).toEqual(160.01);
  expect(
    round(allocated.reduce((sum, row) => sum + row.appliedAmount, 0))
  ).toEqual(0.01);
});

it("funding respects configured zero and three document decimals", () => {
  const whole = allocate(
    source("current", 13, 2),
    [request("invoice", 12, 2)],
    { currencyDecimals: 0 }
  );
  expect(whole.newOnAccountDocument).toEqual(1);
  const three = allocate(
    source("current", 1.005),
    [request("invoice", 1.001)],
    { currencyDecimals: 3 }
  );
  expect(three.newOnAccountDocument).toEqual(0.004);
  expect(three.sourceRemainders[0]?.remainingBase).toEqual(0.004);
});

it("empty request rows do not produce empty settlements", () => {
  const result = allocate(source("current", 20), [
    request("invoice", 0, 1, { remainingDocument: 10, remainingBase: 10 })
  ]);
  expect(result.applications).toEqual([]);
  expect(result.newOnAccountDocument).toEqual(20);
});

it("funding rejects target document over-application and excess target relief", () => {
  expect(() =>
    allocate(source("current", 120), [
      request("invoice", 110.01, 1.1, {
        remainingDocument: 110,
        remainingBase: 100
      })
    ])
  ).toThrow("target");
  expect(() =>
    allocate(source("current", 110), [
      request("invoice", 110, 1.1, { discountAmount: 0.01 })
    ])
  ).toThrow("target");
  expect(() =>
    allocate(source("current", 0), [
      request("invoice", 0, 1.1, {
        remainingDocument: 11,
        remainingBase: 10,
        discountAmount: 11
      })
    ])
  ).toThrow("target");
});

it("funding refuses invalid rates, amounts, document precision, and unsafe integer units", () => {
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() =>
      allocate({ ...source("current", 1), exchangeRate: invalid }, [])
    ).toThrow("rate");
    expect(() =>
      allocate(source("current", 1), [
        { ...request("a", 1), targetExchangeRate: invalid }
      ])
    ).toThrow("rate");
  }
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() =>
      allocate({ ...source("current", 1), remainingDocument: invalid }, [])
    ).toThrow();
    expect(() =>
      allocate({ ...source("current", 1), remainingBase: invalid }, [])
    ).toThrow();
    for (const key of [
      "requestedDocumentPrincipal",
      "discountAmount",
      "writeOffAmount",
      "remainingBase",
      "remainingDocument"
    ] as const) {
      expect(() =>
        allocate(source("current", 1), [{ ...request("a", 1), [key]: invalid }])
      ).toThrow();
    }
  }
  expect(() => allocate(source("current", 1.001), [])).toThrow("precision");
  expect(() => allocate(source("current", 1), [request("a", 0.001)])).toThrow(
    "precision"
  );
  expect(() =>
    allocate(source("current", Number.MAX_SAFE_INTEGER), [])
  ).toThrow("safe");
  expect(() =>
    allocate({ ...source("current", 1), remainingBase: Number.MAX_VALUE }, [])
  ).toThrow();
  expect(() =>
    allocate(source("current", 1), [], { currencyDecimals: -1 })
  ).toThrow("decimal");
});

it("inconsistent exhausted source snapshot cannot retain unreleased carrying base", () => {
  expect(() =>
    allocate(source("current", 0, 3, { remainingBase: 0.00001 }), [])
  ).toThrow("carrying");
  expect(() =>
    allocate(source("current", 0), [], {
      priorSources: [source("credit", 0, 3, { remainingBase: 0.00001 })]
    })
  ).toThrow("carrying");
});

it("inconsistent discount-only closure cannot leave target carrying base behind", () => {
  expect(() =>
    allocate(source("current", 0), [
      request("invoice", 0, 3, {
        remainingDocument: 1,
        remainingBase: 0.33334,
        discountAmount: 0.33333
      })
    ])
  ).toThrow("carrying");
  const complete = allocate(source("current", 0), [
    request("invoice", 0, 3, {
      remainingDocument: 1,
      remainingBase: 0.33334,
      discountAmount: 0.33334
    })
  ]);
  expect(firstApplication(complete.applications).discountAmount).toEqual(
    0.33334
  );
});

it("settlement effectiveness requires the owning posted parent", () => {
  const row = {
    paymentId: null,
    memoId: null,
    appliedViaPaymentId: null,
    paymentStatus: null,
    memoStatus: null,
    viaStatus: null
  };
  expect(isEffectiveSettlement({ ...row, paymentStatus: "Posted" })).toEqual(
    false
  );
  expect(isEffectiveSettlement({ ...row, memoStatus: "Posted" })).toEqual(
    false
  );
  for (const status of ["Draft", "Posted", "Voided"]) {
    expect(
      isEffectiveSettlement({
        ...row,
        paymentId: "payment",
        paymentStatus: status
      })
    ).toEqual(status === "Posted");
    expect(
      isEffectiveSettlement({
        ...row,
        memoId: "memo",
        memoStatus: "Posted",
        appliedViaPaymentId: "payment",
        viaStatus: status
      })
    ).toEqual(status === "Posted");
  }
  expect(
    isEffectiveSettlement({ ...row, memoId: "memo", memoStatus: "Posted" })
  ).toEqual(true);
  expect(
    isEffectiveSettlement({
      ...row,
      paymentId: "payment",
      paymentStatus: "Draft",
      memoId: "memo",
      memoStatus: "Posted"
    })
  ).toEqual(false);
});
it("invoice reducers preserve signed controls and aggregate before rounding", () => {
  for (const isAR of [true, false]) {
    const invoice = { id: "invoice", totalAmount: 90, exchangeRate: 1 };
    const controls = new Map([["invoice", 100 - 10]]);
    const row = {
      targetSalesInvoiceId: "invoice",
      targetPurchaseInvoiceId: "invoice",
      sourceAmount: 90,
      appliedAmount: 90,
      discountAmount: 0,
      writeOffAmount: 0
    };
    expect(invoiceRemainingAmounts(invoice, [row], controls, 2, isAR)).toEqual({
      remainingDocument: 0,
      remainingBase: 0
    });
    expect(() =>
      invoiceRemainingAmounts(
        invoice,
        [{ ...row, sourceAmount: 91 }],
        controls,
        2,
        isAR
      )
    ).toThrow("excessive settlements");
  }
  expect(
    reduceInvoiceSettlements(
      Array.from({ length: 1001 }, () => ({
        sourceAmount: 0,
        appliedAmount: 0.000004,
        discountAmount: 0,
        writeOffAmount: 0
      })),
      1,
      2
    )
  ).toEqual({ document: 0, base: 0.004 });
  expect(
    reduceInvoiceSettlements(
      [
        {
          sourceAmount: 0.1,
          appliedAmount: 0.09091,
          discountAmount: 0.004,
          writeOffAmount: 0.004
        },
        {
          sourceAmount: 0.2,
          appliedAmount: 0.18182,
          discountAmount: 0.004,
          writeOffAmount: 0.004
        }
      ],
      1.1,
      2
    )
  ).toEqual({ document: 0.32, base: 0.28873 });
});
it("source reduction preserves principal, final carry and AP FX direction", () => {
  const payment = {
    id: "source",
    totalAmount: 160.01,
    exchangeRate: 16000,
    postingDate: null,
    paymentDate: "2026-09-07",
    currencyCode: "EUR"
  };
  const use = {
    paymentId: "current",
    sourcePaymentId: "source",
    sourceAmount: 160,
    appliedAmount: 0.01,
    fxGainLossAmount: 0
  };
  const decimals = new Map([["EUR", 2]]);
  expect(remainingFundingSources([payment], [use], decimals, true)[0]).toEqual({
    paymentId: "source",
    postingDate: "2026-09-07",
    exchangeRate: 16000,
    remainingDocument: 0.01,
    remainingBase: 0
  });
  expect(
    remainingFundingSources(
      [payment],
      [use, { ...use, sourceAmount: 0.01, appliedAmount: 0 }],
      decimals,
      true
    )
  ).toEqual([]);
  expect(
    remainingFundingSources(
      [{ ...payment, totalAmount: 1, exchangeRate: 3 }],
      [{ ...use, sourceAmount: 0.5, appliedAmount: 0.16667 }],
      decimals,
      true
    )[0]?.remainingBase
  ).toEqual(0.16666);
  expect(
    remainingFundingSources(
      [{ ...payment, totalAmount: 110, exchangeRate: 1.1 }],
      [{ ...use, sourceAmount: 55, appliedAmount: 60, fxGainLossAmount: 10 }],
      decimals,
      false
    )[0]?.remainingBase
  ).toEqual(50);
  expect(
    remainingFundingSources(
      [{ ...payment, totalAmount: 3, exchangeRate: 3 }],
      [
        { ...use, sourceAmount: 1, appliedAmount: 0.33333 },
        { ...use, sourceAmount: 1, appliedAmount: 0.33333 }
      ],
      decimals,
      true
    )[0]?.remainingBase
  ).toEqual(0.33334);
  for (const principal of [null, -1, Number.NaN]) {
    expect(() =>
      remainingFundingSources(
        [payment],
        [{ ...use, sourceAmount: principal }],
        decimals,
        true
      )
    ).toThrow("principal");
  }
  expect(() =>
    remainingFundingSources(
      [payment],
      [{ ...use, sourceAmount: 161 }],
      decimals,
      true
    )
  ).toThrow("Invalid remaining");
});
it("legacy settlements without a document principal derive it from applied base", () => {
  const legacy = {
    sourceAmount: null,
    appliedAmount: 110,
    discountAmount: 0,
    writeOffAmount: 0
  };
  expect(reduceInvoiceSettlements([legacy], 1.1, 2)).toEqual({
    document: 121,
    base: 110
  });
  expect(
    reduceInvoiceSettlements([legacy, { ...legacy, sourceAmount: 121 }], 1.1, 2)
  ).toEqual({ document: 242, base: 220 });
  for (const isAR of [true, false]) {
    const invoice = { id: "invoice", totalAmount: 200, exchangeRate: 1.1 };
    const row = {
      ...legacy,
      targetSalesInvoiceId: "invoice",
      targetPurchaseInvoiceId: "invoice"
    };
    expect(
      invoiceRemainingAmounts(
        invoice,
        [row],
        new Map([["invoice", 200]]),
        2,
        isAR
      )
    ).toEqual({ remainingDocument: 99, remainingBase: 90 });
  }
  const payment = {
    id: "p",
    totalAmount: 220,
    exchangeRate: 1.1,
    postingDate: "2026-01-01",
    paymentDate: "2026-01-01",
    currencyCode: "EUR"
  };
  const decimals = new Map([["EUR", 2]]);
  const direct = {
    paymentId: "p",
    sourcePaymentId: null,
    sourceAmount: null,
    appliedAmount: 110,
    fxGainLossAmount: null
  };
  expect(remainingFundingSources([payment], [direct], decimals, true)).toEqual([
    {
      paymentId: "p",
      postingDate: "2026-01-01",
      exchangeRate: 1.1,
      remainingDocument: 99,
      remainingBase: 90
    }
  ]);
  expect(() =>
    remainingFundingSources(
      [payment],
      [{ ...direct, paymentId: "q", sourcePaymentId: "p" }],
      decimals,
      true
    )
  ).toThrow("missing its document principal");
  const tiny = { ...direct, appliedAmount: 0.004 };
  expect(
    reduceInvoiceSettlements(
      [tiny, tiny].map((row) => ({
        ...row,
        discountAmount: 0,
        writeOffAmount: 0
      })),
      1.1,
      2
    ).document
  ).toEqual(0);
  expect(
    remainingFundingSources([payment], [tiny, tiny], decimals, true)[0]!
      .remainingDocument
  ).toEqual(220);
});

const ra1 = { type: "rentalAgreement" as const, id: "ra-1" };
const so1 = { type: "salesOrder" as const, id: "so-1" };

it("a deposit payment is refused on another document's invoice, naming the deposit", () => {
  const deposit = source("current", 100, 1, {
    scope: { ...ra1, readableId: "RA000001" }
  });
  expect(() =>
    allocate(deposit, [
      request("own", 40, 1, { rentalAgreementIds: ["ra-1"] }),
      request("other", 10, 1, { rentalAgreementIds: ["ra-3"] })
    ])
  ).toThrow(
    "A deposit for RA000001 can only be applied to that agreement's invoices"
  );
  // Even a discount-only row on another document's invoice is refused.
  expect(() =>
    allocate(source("current", 100, 1, { scope: so1 }), [
      request("other", 0, 1, {
        remainingDocument: 10,
        remainingBase: 10,
        discountAmount: 5
      })
    ])
  ).toThrow(
    "A sales order deposit can only be applied to that order's invoices"
  );
  const own = allocate(deposit, [
    request("own", 40, 1, { rentalAgreementIds: ["ra-1"] })
  ]);
  expect(own.newOnAccountDocument).toBe(60);
  expect(depositScopeMessage({ ...so1, readableId: "SO000123" })).toBe(
    "A deposit for SO000123 can only be applied to that order's invoices"
  );
});

it("a purchase order prepayment funds only an invoice billing that order", () => {
  const po1 = { type: "purchaseOrder" as const, id: "po-1" };
  const result = allocate(
    source("current", 0),
    [
      request("other", 50, 1, { purchaseOrderIds: ["po-2"] }),
      request("own", 40, 1, { purchaseOrderIds: ["po-1", "po-3"] })
    ],
    {
      priorSources: [
        source("prepayment", 40, 1, { postingDate: "2026-09-01", scope: po1 }),
        source("ordinary", 50, 1, { postingDate: "2026-09-05" })
      ]
    }
  );
  expect(
    result.applications.map((a) => [
      a.targetId,
      a.sourcePaymentId,
      a.sourceAmount
    ])
  ).toEqual([
    ["other", "ordinary", 50],
    ["own", "prepayment", 40]
  ]);
  expect(() =>
    allocate(
      source("current", 100, 1, { scope: { ...po1, readableId: "PO000012" } }),
      [request("other", 10, 1, { purchaseOrderIds: ["po-2"] })]
    )
  ).toThrow(
    "A prepayment for PO000012 can only be applied to that order's invoices"
  );
  expect(fundingScopeOf({ purchaseOrderId: "po-1" })).toEqual(po1);
});

it("fundingScopeOf and remainingFundingSources carry a deposit's document onto its source", () => {
  expect(
    fundingScopeOf({ rentalAgreementId: "ra-1", salesOrderId: null })
  ).toEqual(ra1);
  expect(fundingScopeOf({ salesOrderId: "so-1" })).toEqual(so1);
  expect(fundingScopeOf({})).toBeNull();
  const rows = [
    {
      id: "deposit",
      totalAmount: 10,
      exchangeRate: 1,
      postingDate: "2026-09-01",
      paymentDate: "2026-09-01",
      currencyCode: "USD",
      scope: ra1
    },
    {
      id: "ordinary",
      totalAmount: 5,
      exchangeRate: 1,
      postingDate: "2026-09-02",
      paymentDate: "2026-09-02",
      currencyCode: "USD"
    }
  ];
  const sources = remainingFundingSources(
    rows,
    [],
    new Map([["USD", 2]]),
    true
  );
  expect(sources[0]).toMatchObject({ paymentId: "deposit", scope: ra1 });
  expect(sources[1]).not.toHaveProperty("scope");
});

it("fundable amounts follow the allocator's order and eligibility, so they allocate", () => {
  const currentPayment = source("current", 30);
  const priorSources = [
    source("deposit", 40, 1, { postingDate: "2026-09-01", scope: ra1 }),
    source("ordinary", 25, 1, { postingDate: "2026-09-05" })
  ];
  const targets = [
    { id: "other", remainingDocument: 100, rentalAgreementIds: ["ra-3"] },
    { id: "own", remainingDocument: 100, rentalAgreementIds: ["ra-1"] }
  ];
  const amounts = fundableDocumentAmounts({
    currentPayment,
    priorSources,
    currencyDecimals: 2,
    requests: targets.map((t) => ({
      ...t,
      maximumDocument: t.remainingDocument
    }))
  });
  // other: current 30 + ordinary 25; own: only its deposit is left.
  expect(amounts).toEqual([55, 40]);
  const result = allocate(
    currentPayment,
    targets.map((t, i) =>
      request(t.id, amounts[i]!, 1, {
        remainingDocument: 100,
        remainingBase: 100,
        rentalAgreementIds: t.rentalAgreementIds
      })
    ),
    { priorSources }
  );
  expect(result.applications).toHaveLength(3);
  // A deposit payment can fund nothing outside its document.
  expect(
    fundableDocumentAmounts({
      currentPayment: source("current", 30, 1, { scope: ra1 }),
      priorSources: [],
      currencyDecimals: 2,
      requests: [
        { maximumDocument: 10, rentalAgreementIds: ["ra-3"] },
        { maximumDocument: 50, rentalAgreementIds: ["ra-1"] }
      ]
    })
  ).toEqual([0, 30]);
});

it("a contract deposit funds only invoices of its own contract", () => {
  const contract = { type: "customerContract" as const, id: "cc-1" };
  expect(fundingScopeOf({ customerContractId: "cc-1" })).toEqual(contract);

  // Progress payment liquidation: the contract deposit pays part of the
  // delivery invoice, the cash pays the rest.
  const result = allocate(
    source("current", 20),
    [request("delivery", 100, 1, { customerContractIds: ["cc-1"] })],
    { priorSources: [source("progress", 80, 1, { scope: contract })] }
  );
  expect(
    result.applications.map((application) => application.sourcePaymentId)
  ).toEqual([null, "progress"]);

  expect(() =>
    allocate(
      source("current", 0),
      [request("other", 50, 1, { customerContractIds: ["cc-2"] })],
      { priorSources: [source("progress", 80, 1, { scope: contract })] }
    )
  ).toThrow("Insufficient payment funding for target: other");
  expect(() =>
    allocate(source("current", 50, 1, { scope: contract }), [
      request("other", 10, 1, { customerContractIds: ["cc-2"] })
    ])
  ).toThrow(
    "A contract deposit can only be applied to that contract's invoices"
  );
  expect(depositScopeMessage({ ...contract, readableId: "CC000007" })).toBe(
    "A deposit for CC000007 can only be applied to that contract's invoices"
  );
});

it("refunds oldest advances at their own carrying rates and exhausts the exact final residue", () => {
  const scope = { type: "purchaseOrder" as const, id: "po" };
  expect(
    allocateDepositRefund({
      scope,
      sources: [
        source("later", 100, 2, { scope, postingDate: "2026-09-02" }),
        source("first", 10, 3, {
          scope,
          postingDate: "2026-09-01",
          remainingBase: 3.34
        })
      ],
      requestedDocumentPrincipal: 15,
      currencyDecimals: 2
    })
  ).toEqual([
    {
      sourcePaymentId: "first",
      sourceAmount: 10,
      carryingBase: 3.34,
      sourceExchangeRate: 3
    },
    {
      sourcePaymentId: "later",
      sourceAmount: 5,
      carryingBase: 2.5,
      sourceExchangeRate: 2
    }
  ]);
});

it("refuses refunds exceeding advances held for the exact document", () => {
  const scope = { type: "purchaseOrder" as const, id: "po" };
  expect(() =>
    allocateDepositRefund({
      scope,
      sources: [
        source("ordinary", 100),
        source("other-order", 100, 1, { scope: { ...scope, id: "other" } }),
        source("other-type", 100, 1, {
          scope: { type: "salesOrder", id: "po" }
        }),
        source("own", 10, 1, { scope })
      ],
      requestedDocumentPrincipal: 11,
      currencyDecimals: 2
    })
  ).toThrow();
});

it("rejects refund principal or source balances whose currency units are unsafe", () => {
  const scope = { type: "purchaseOrder" as const, id: "po" };
  for (const [requestedDocumentPrincipal, available] of [
    [100000000000000.03, 100000000000000.03],
    [1, 100000000000000.03]
  ] as const) {
    expect(() =>
      allocateDepositRefund({
        scope,
        sources: [source("advance", available, 1, { scope })],
        requestedDocumentPrincipal,
        currencyDecimals: 2
      })
    ).toThrow(/safe document currency units/);
  }
  expect(
    allocateDepositRefund({
      scope,
      sources: [source("advance", 0.3, 1, { scope })],
      requestedDocumentPrincipal: 0.1 + 0.2,
      currencyDecimals: 2
    })
  ).toEqual([
    {
      sourcePaymentId: "advance",
      sourceAmount: 0.3,
      carryingBase: 0.3,
      sourceExchangeRate: 1
    }
  ]);
});

it("reserves historical refunds across original advances without counting them twice", () => {
  const scope = { type: "salesOrder" as const, id: "order" };
  const sources = [
    source("a", 110, 1.1, { scope }),
    source("b", 55, 1.1, { scope })
  ];
  const facts = new Map(
    sources.map((source) => [
      source.paymentId,
      { currencyCode: "EUR", accountId: "deposits" }
    ])
  );
  const remaining = reserveLegacyDepositRefunds({
    sources,
    refunds: [
      {
        paymentId: "old-refund",
        postingDate: "2026-09-08",
        currencyCode: "EUR",
        scope,
        principal: 132,
        carryingBase: 120,
        accountId: "deposits"
      }
    ],
    sourceFacts: facts,
    decimals: new Map([["EUR", 2]])
  });
  expect(
    remaining.map((source) => ({
      id: source.paymentId,
      principal: source.remainingDocument,
      base: source.remainingBase
    }))
  ).toEqual([{ id: "b", principal: 33, base: 30 }]);
  expect(sources[0]?.remainingDocument).toBe(110);
});

it.each([
  {
    label: "a different booked account",
    accountId: "other",
    carryingBase: 40,
    postingDate: "2026-09-08",
    currencyCode: "EUR"
  },
  {
    label: "a different booked carrying value",
    accountId: "deposits",
    carryingBase: 35.2,
    postingDate: "2026-09-08",
    currencyCode: "EUR"
  },
  {
    label: "a receipt posted after the refund",
    accountId: "deposits",
    carryingBase: 40,
    postingDate: "2026-09-06",
    currencyCode: "EUR"
  },
  {
    label: "a different currency",
    accountId: "deposits",
    carryingBase: 40,
    postingDate: "2026-09-08",
    currencyCode: "USD"
  }
])("requires reconciliation for historical refunds with $label", (refund) => {
  const scope = { type: "salesOrder" as const, id: "order" };
  expect(() =>
    reserveLegacyDepositRefunds({
      sources: [source("a", 110, 1.1, { scope })],
      refunds: [{ ...refund, paymentId: "old", principal: 44, scope }],
      sourceFacts: new Map([
        ["a", { currencyCode: "EUR", accountId: "deposits" }]
      ]),
      decimals: new Map([
        ["EUR", 2],
        ["USD", 2]
      ])
    })
  ).toThrow(/Reconcile historical deposit refund old/);
});
