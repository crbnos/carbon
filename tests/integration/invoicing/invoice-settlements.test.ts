// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a Draft payment may be applied to and funded from, and what the payment
// composer offers. The allocation arithmetic is tested in
// `packages/utils/src/payment-funding.test.ts`; these run the rows it is given.
import type { KyselyDatabase } from "@carbon/database/client";
import { locationOf, seedBatch } from "@tests/helpers/company";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { sql, type Insertable } from "kysely";
import {
  applyCreditsToInvoices,
  getAvailableCreditsForParty,
  getAvailableOnAccountCredit,
  getAvailableOnAccountCreditSources,
  getMemoApplications,
  getOpenPurchaseInvoicesForSupplier,
  getOpenSalesInvoicesForCustomer,
  replaceInvoiceSettlements,
  upsertPayment
} from "~/modules/invoicing/invoicing.service";

type Applications = Parameters<
  typeof replaceInvoiceSettlements
>[1]["applications"];
type Credits = Parameters<typeof applyCreditsToInvoices>[1]["applications"];
type Settlement = Insertable<KyselyDatabase["invoiceSettlement"]>;

const setPayment = (
  f: InvoicedCompany,
  id: string,
  set: Partial<Insertable<KyselyDatabase["payment"]>>
) =>
  seedBatch(f, (trx) =>
    trx.updateTable("payment").set(set).where("id", "=", id).execute()
  );

const setInvoice = (
  f: InvoicedCompany,
  id: string,
  set: Partial<Insertable<KyselyDatabase["salesInvoice"]>>
) =>
  seedBatch(f, (trx) =>
    trx.updateTable("salesInvoice").set(set).where("id", "=", id).execute()
  );

const supplier = (f: InvoicedCompany) =>
  f.db
    .insertInto("supplier")
    .values({ name: `${f.companyId} supplier`, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow()
    .then(({ id }) => id);

const anotherCustomer = (f: InvoicedCompany) =>
  f.db
    .insertInto("customer")
    .values({
      name: "Another customer",
      readableId: "CUST-ANOTHER",
      companyId: f.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow()
    .then(({ id }) => id);

/** 110 EUR billed by a supplier at 1.1: 100 in the base currency. */
async function purchaseInvoice(
  f: InvoicedCompany,
  supplierId: string,
  control: { amount?: number; description?: string }[] = [{}]
) {
  const interaction = await f.db
    .insertInto("supplierInteraction")
    .values({ supplierId, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const id = crypto.randomUUID();
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id,
        invoiceId: id,
        supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "EUR",
        exchangeRate: 1.1,
        status: "Open",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId: id,
        invoiceLineType: "G/L Account",
        quantity: 1,
        supplierUnitPrice: 110,
        exchangeRate: 1.1,
        accountId: f.account("loss"),
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
  });
  await controlLines(f, id, "Purchase Invoice", control);
  return { id, interactionId: interaction.id };
}

/** Posts `lines` on an invoice's control account, over its own sales line. */
async function controlLines(
  f: InvoicedCompany,
  documentId: string,
  sourceType: "Sales Invoice" | "Purchase Invoice",
  lines: { amount?: number; description?: string }[]
) {
  const period = await f.db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: crypto.randomUUID(),
        accountingPeriodId: period.id,
        companyId: f.companyId,
        sourceType,
        status: "Posted",
        postingDate: "2026-09-01",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        lines.flatMap(({ amount = 100, description }) =>
          [
            {
              accountId: f.account("control"),
              description:
                description ??
                (sourceType === "Sales Invoice"
                  ? "Accounts Receivable"
                  : "Accounts Payable")
            },
            { accountId: f.account("sales"), description: "Offset" }
          ].map((line) => ({
            ...line,
            amount,
            quantity: 1,
            documentType: "Invoice" as const,
            documentId,
            journalLineReference: documentId,
            journalId: journal.id,
            companyId: f.companyId
          }))
        )
      )
      .execute();
  });
}

/** A posted customer credit of 55 EUR at 1.1: 50 in the base currency. */
async function memo(
  f: InvoicedCompany,
  overrides: Partial<Insertable<KyselyDatabase["memo"]>> = {}
) {
  const id = crypto.randomUUID();
  await seedBatch(f, (trx) =>
    trx
      .insertInto("memo")
      .values({
        id,
        memoId: id,
        direction: "Credit",
        status: "Posted",
        customerId: f.customerId,
        memoDate: "2026-09-01",
        postingDate: "2026-09-01",
        currencyCode: "EUR",
        exchangeRate: 1.1,
        amount: 55,
        companyId: f.companyId,
        createdBy: "system",
        ...overrides
      })
      .execute()
  );
  return id;
}

const settle = (
  f: InvoicedCompany,
  values: Omit<
    Settlement,
    | "companyId"
    | "createdBy"
    | "appliedDate"
    | "sourceExchangeRate"
    | "targetExchangeRate"
  >
) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("invoiceSettlement")
      .values({
        sourceExchangeRate: 1.1,
        targetExchangeRate: 1.1,
        appliedDate: "2026-09-01",
        companyId: f.companyId,
        createdBy: "system",
        ...values
      })
      .execute()
  );

const settlementsOf = (f: InvoicedCompany, paymentId: string) =>
  f.db
    .selectFrom("invoiceSettlement")
    .select([
      "paymentId",
      "sourcePaymentId",
      "memoId",
      "appliedViaPaymentId",
      "targetSalesInvoiceId",
      "targetPurchaseInvoiceId",
      "targetMemoId",
      "sourceAmount",
      "appliedAmount",
      "fxGainLossAmount",
      "sourceExchangeRate",
      "targetExchangeRate"
    ])
    .where((eb) =>
      eb.or([
        eb("paymentId", "=", paymentId),
        eb("appliedViaPaymentId", "=", paymentId)
      ])
    )
    .execute();

/** The fixture's invoice in full, from a payment at 1.2. */
const application = (
  f: InvoicedCompany,
  overrides: Partial<Applications[number]> = {}
): Applications[number] => ({
  targetSalesInvoiceId: f.invoiceId,
  appliedAmount: 100,
  discountAmount: 0,
  writeOffAmount: 0,
  targetExchangeRate: 1.1,
  sourceExchangeRate: 1.2,
  sourceAmount: 110,
  appliedDate: "2026-09-07",
  ...overrides
});

const replace = (
  f: InvoicedCompany,
  paymentId: string,
  applications: Applications
) =>
  replaceInvoiceSettlements(f.db, {
    paymentId,
    companyId: f.companyId,
    createdBy: "system",
    applications
  });

const applyCredits = (
  f: InvoicedCompany,
  paymentId: string,
  applications: Credits
) =>
  applyCreditsToInvoices(f.db, {
    paymentId,
    companyId: f.companyId,
    createdBy: "system",
    side: "sales",
    appliedDate: "2026-09-07",
    applications
  });

test("a payment's application takes its base principal and realized FX from the invoice and payment rows", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  // 110 EUR at 1.2 is 91.66667 paid against 100 billed: FX −8.33333.
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await replace(company, paymentId, [application(company)]);
  expect(await settlementsOf(company, paymentId)).toEqual([
    {
      paymentId,
      sourcePaymentId: null,
      memoId: null,
      appliedViaPaymentId: null,
      targetSalesInvoiceId: company.invoiceId,
      targetPurchaseInvoiceId: null,
      targetMemoId: null,
      sourceAmount: 110,
      appliedAmount: 100,
      fxGainLossAmount: -8.33333,
      sourceExchangeRate: 1.2,
      targetExchangeRate: 1.1
    }
  ]);
});

test("a supplier payment gives FX the opposite sign and pays the recorded payable", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const supplierId = await supplier(company);
  const invoice = await purchaseInvoice(company, supplierId, [
    { amount: 100.00001 }
  ]);
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await setPayment(company, paymentId, {
    paymentType: "Disbursement",
    customerId: null,
    supplierId
  });
  await replace(company, paymentId, [
    application(company, {
      targetSalesInvoiceId: undefined,
      targetPurchaseInvoiceId: invoice.id
    })
  ]);
  expect(await settlementsOf(company, paymentId)).toMatchObject([
    {
      targetSalesInvoiceId: null,
      targetPurchaseInvoiceId: invoice.id,
      sourceAmount: 110,
      appliedAmount: 100.00001,
      fxGainLossAmount: 8.33334
    }
  ]);
});

test("a refused application leaves the payment's staged applications as they were", async ({
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await replace(company, paymentId, [application(company)]);
  const staged = await settlementsOf(company, paymentId);
  const otherCustomer = await anotherCustomer(company);
  const invoiceThat = async (
    set: Parameters<typeof setInvoice>[2]
  ): Promise<Applications[number]> => {
    const id = await company.invoice();
    await setInvoice(company, id, set);
    return application(company, { targetSalesInvoiceId: id });
  };
  const bill = await purchaseInvoice(company, await supplier(company));
  const refused: [Applications[number], RegExp][] = [
    [application(company, { targetExchangeRate: 2 }), /target exchange rate/i],
    [application(company, { sourceExchangeRate: 2 }), /source exchange rate/i],
    [
      application(company, { sourcePaymentId: paymentId } as never),
      /server-authoritative/
    ],
    [
      application(company, { fxGainLossAmount: 50 } as never),
      /server-authoritative/
    ],
    [application(company, { memoId: "memo" }), /server-authoritative/],
    [
      application(company, { sourceAmount: 0.015, appliedAmount: 0.01364 }),
      /precision/
    ],
    [application(company, { sourceAmount: 110.01 }), /./],
    [
      application(company, { targetSalesInvoiceId: otherCompany.invoiceId }),
      /not found/
    ],
    [await invoiceThat({ customerId: otherCustomer }), /same party/],
    [await invoiceThat({ currencyCode: "USD" }), /currency must match/],
    [await invoiceThat({ status: "Draft" }), /not open/],
    [await invoiceThat({ status: "Voided" }), /not open/],
    [
      application(company, {
        targetSalesInvoiceId: undefined,
        targetPurchaseInvoiceId: bill.id
      }),
      /same-side/
    ],
    [
      application(company, {
        targetSalesInvoiceId: undefined,
        targetMemoId: await memo(company)
      }),
      /same-side/
    ]
  ];
  for (const [app, message] of refused) {
    await expect(replace(company, paymentId, [app])).rejects.toThrow(message);
    expect(await settlementsOf(company, paymentId)).toEqual(staged);
  }

  await setPayment(company, paymentId, { currencyCode: "GBP" });
  await setInvoice(company, company.invoiceId, { currencyCode: "GBP" });
  await expect(
    replace(company, paymentId, [application(company)])
  ).rejects.toThrow(/decimal places/);
  await setPayment(company, paymentId, {
    currencyCode: "EUR",
    status: "Posted"
  });
  await expect(replace(company, paymentId, [])).rejects.toThrow(/Draft/);
  await setPayment(company, paymentId, { status: "Draft" });
  await expect(
    replaceInvoiceSettlements(otherCompany.db, {
      paymentId,
      companyId: otherCompany.companyId,
      createdBy: "system",
      applications: []
    })
  ).rejects.toThrow("Payment not found");
  expect(await settlementsOf(company, paymentId)).toEqual(staged);
});

test("a payment draws credit only from the same customer's posted receipts in its currency", async ({
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const otherCustomer = await anotherCustomer(company);
  const credit = (owner: InvoicedCompany = company) =>
    owner.payment({ status: "Posted", noApplication: true });
  await setPayment(company, await credit(), { customerId: otherCustomer });
  await setPayment(company, await credit(), { currencyCode: "USD" });
  await setPayment(company, await credit(), { status: "Draft" });
  await setPayment(company, await credit(), { status: "Voided" });
  await setPayment(company, await credit(), { paymentType: "Disbursement" });
  await credit(otherCompany);

  const paymentId = await company.payment({
    amount: 0,
    rate: 1.2,
    noApplication: true
  });
  await expect(
    replace(company, paymentId, [application(company)])
  ).rejects.toThrow(
    `Insufficient payment funding for target: ${company.invoiceId}`
  );

  const prior = await credit();
  // A Draft payment's use of the credit does not reserve it.
  const draft = await company.payment({
    amount: 0,
    invoiceId: await company.invoice(),
    sourcePaymentId: prior
  });
  await replace(company, paymentId, [application(company)]);
  expect(await settlementsOf(company, paymentId)).toMatchObject([
    {
      sourcePaymentId: prior,
      sourceExchangeRate: 1.1,
      sourceAmount: 110,
      appliedAmount: 100,
      fxGainLossAmount: 0
    }
  ]);

  await setPayment(company, draft, { status: "Posted" });
  await expect(
    replace(company, paymentId, [application(company)])
  ).rejects.toThrow("Insufficient payment funding");
});

test("a cent whose base rounds to zero keeps its document principal", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const invoiceId = await company.invoice({ amount: 0.0000001, rate: 100000 });
  const paymentId = await company.payment({
    amount: 0.01,
    rate: 100000,
    noApplication: true
  });
  await replace(company, paymentId, [
    application(company, {
      targetSalesInvoiceId: invoiceId,
      sourceAmount: 0.01,
      appliedAmount: 0,
      sourceExchangeRate: 100000,
      targetExchangeRate: 100000
    })
  ]);
  expect(await settlementsOf(company, paymentId)).toMatchObject([
    { sourceAmount: 0.01, appliedAmount: 0 }
  ]);
});

test("cash beside a staged credit is refused once the credit's memo is voided", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memo(company, { amount: 11 });
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await applyCredits(company, paymentId, [
    { memoId, invoiceId: company.invoiceId, amount: 10, sourceAmount: 11 }
  ]);
  // The credit's 11 EUR of the invoice's 110 are taken.
  await expect(
    replace(company, paymentId, [application(company)])
  ).rejects.toThrow();
  const rest = application(company, { sourceAmount: 99, appliedAmount: 90 });
  await replace(company, paymentId, [rest]);
  const staged = await settlementsOf(company, paymentId);
  expect(staged).toHaveLength(2);

  await seedBatch(company, (trx) =>
    trx
      .updateTable("memo")
      .set({ status: "Voided" })
      .where("id", "=", memoId)
      .execute()
  );
  await expect(replace(company, paymentId, [rest])).rejects.toThrow(
    "Staged applications must use a posted credit memo"
  );
  expect(await settlementsOf(company, paymentId)).toEqual(staged);
});

test("a supplier prepayment funds only the invoices that bill its order", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const supplierId = await supplier(company);
  const invoice = await purchaseInvoice(company, supplierId);
  const [own, another] = [crypto.randomUUID(), crypto.randomUUID()];
  await db
    .insertInto("purchaseOrder")
    .values(
      [own, another].map((id) => ({
        id,
        purchaseOrderId: id,
        supplierId,
        supplierInteractionId: invoice.interactionId,
        currencyCode: "EUR",
        exchangeRate: 1.1,
        companyId: company.companyId,
        createdBy: "system",
        status: "To Receive and Invoice" as const
      }))
    )
    .execute();
  const billsOrder = (purchaseOrderId: string) =>
    seedBatch(company, (trx) =>
      trx
        .updateTable("purchaseInvoiceLine")
        .set({ purchaseOrderId })
        .where("invoiceId", "=", invoice.id)
        .execute()
    );
  const disbursement = async (
    status: "Draft" | "Posted",
    purchaseOrderId: string | null
  ) => {
    const id = await company.payment({
      status,
      amount: purchaseOrderId ? 110 : 0,
      noApplication: true
    });
    await setPayment(company, id, {
      paymentType: "Disbursement",
      customerId: null,
      supplierId,
      purchaseOrderId
    });
    return id;
  };
  const app = application(company, {
    targetSalesInvoiceId: undefined,
    targetPurchaseInvoiceId: invoice.id,
    sourceExchangeRate: 1.1
  });

  const prepayment = await disbursement("Posted", own);
  const paymentId = await disbursement("Draft", null);
  await billsOrder(another);
  await expect(replace(company, paymentId, [app])).rejects.toThrow(
    `Insufficient payment funding for target: ${invoice.id}`
  );
  const direct = await disbursement("Draft", own);
  await expect(replace(company, direct, [app])).rejects.toThrow(
    `A prepayment for ${own} can only be applied to that order's invoices`
  );
  expect(await settlementsOf(company, direct)).toEqual([]);

  await billsOrder(own);
  await replace(company, paymentId, [app]);
  expect(await settlementsOf(company, paymentId)).toMatchObject([
    { sourcePaymentId: prepayment, sourceAmount: 110, appliedAmount: 100 }
  ]);
});

test("a refund pays back its memo's exact principal, with FX in the direction of the cash", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const supplierId = await supplier(company);
  // 55 EUR at 1.25 is 44 of cash against 50 carried.
  for (const [party, fxGainLossAmount] of [
    [{ customerId: company.customerId, supplierId: null }, 6],
    [{ customerId: null, supplierId }, -6]
  ] as const) {
    const memoId = await memo(company, {
      ...party,
      direction: party.customerId ? "Credit" : "Debit"
    });
    const paymentId = await company.payment({
      amount: 55,
      rate: 1.25,
      noApplication: true
    });
    await setPayment(company, paymentId, {
      ...party,
      paymentType: party.customerId ? "Disbursement" : "Receipt"
    });
    await replace(company, paymentId, [
      application(company, {
        targetSalesInvoiceId: undefined,
        targetMemoId: memoId,
        sourceAmount: 55,
        sourceExchangeRate: 1.25,
        appliedAmount: 50
      })
    ]);
    expect(await settlementsOf(company, paymentId)).toMatchObject([
      {
        targetMemoId: memoId,
        targetSalesInvoiceId: null,
        targetPurchaseInvoiceId: null,
        sourcePaymentId: null,
        sourceAmount: 55,
        appliedAmount: 50,
        fxGainLossAmount
      }
    ]);
  }
});

test("a supplier refund is refused for another party, currency, direction or unposted memo, for adjustments, and beyond the memo", async ({
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const supplierId = await supplier(company);
  const debit = (overrides: Parameters<typeof memo>[1] = {}) =>
    memo(company, {
      customerId: null,
      supplierId,
      direction: "Debit",
      ...overrides
    });
  const otherSupplier = await db
    .insertInto("supplier")
    .values({
      name: "Another supplier",
      readableId: "SUP-ANOTHER",
      companyId: company.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const paymentId = await company.payment({
    amount: 100,
    rate: 1.25,
    noApplication: true
  });
  await setPayment(company, paymentId, { customerId: null, supplierId });
  const refund = (
    targetMemoId: string | undefined,
    overrides: Partial<Applications[number]> = {}
  ) =>
    application(company, {
      targetSalesInvoiceId: undefined,
      targetMemoId,
      sourceAmount: 55,
      sourceExchangeRate: 1.25,
      appliedAmount: 50,
      ...overrides
    });
  const good = await debit();
  const matching = /posted reducing memo/;
  for (const [app, message] of [
    [refund(await debit({ supplierId: otherSupplier.id })), matching],
    [refund(await debit({ currencyCode: "USD" })), matching],
    [refund(await debit({ direction: "Credit" })), matching],
    [refund(await debit({ status: "Draft" })), matching],
    [refund(await memo(otherCompany)), /not found in this company/],
    [refund(good, { discountAmount: 1 }), /without adjustments/],
    [refund(good, { writeOffAmount: 1 }), /without adjustments/],
    [refund(good, { sourceAmount: 56 }), /./],
    [
      refund(undefined, {
        targetPurchaseInvoiceId: (await purchaseInvoice(company, supplierId)).id
      }),
      /without adjustments/
    ]
  ] as [Applications[number], RegExp][]) {
    await expect(replace(company, paymentId, [app])).rejects.toThrow(message);
    expect(await settlementsOf(company, paymentId)).toEqual([]);
  }
  await replace(company, paymentId, [refund(good)]);
});

test("a credit applied to an invoice keeps the memo's exact document principal", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memo(company);
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await applyCredits(company, paymentId, [
    { memoId, invoiceId: company.invoiceId, amount: 50 }
  ]);
  expect(await settlementsOf(company, paymentId)).toEqual([
    {
      paymentId: null,
      sourcePaymentId: null,
      memoId,
      appliedViaPaymentId: paymentId,
      targetSalesInvoiceId: company.invoiceId,
      targetPurchaseInvoiceId: null,
      targetMemoId: null,
      sourceAmount: 55,
      appliedAmount: 50,
      fxGainLossAmount: 0,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1
    }
  ]);
});

test("a refused credit leaves the payment's staged credits as they were", async ({
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const otherCustomer = await anotherCustomer(company);
  const good = await memo(company);
  const paymentId = await company.payment({ rate: 1.2, noApplication: true });
  await applyCredits(company, paymentId, [
    { memoId: good, invoiceId: company.invoiceId, amount: 50 }
  ]);
  const staged = await settlementsOf(company, paymentId);

  const refunded = await memo(company);
  const refund = await company.payment({
    status: "Posted",
    noApplication: true
  });
  await setPayment(company, refund, { paymentType: "Disbursement" });
  await settle(company, {
    paymentId: refund,
    targetMemoId: refunded,
    sourceAmount: 55,
    appliedAmount: 50,
    fxGainLossAmount: 6
  });
  const credit = (
    memoId: string,
    overrides: Partial<Credits[number]> = {}
  ): Credits[number] => ({
    memoId,
    invoiceId: company.invoiceId,
    amount: 50,
    ...overrides
  });
  for (const [app, message] of [
    [credit(await memo(company, { status: "Draft" })), /posted credits/],
    [credit(await memo(company, { direction: "Debit" })), /direction/],
    [credit(await memo(company, { currencyCode: "USD" })), /currency/],
    [credit(await memo(company, { customerId: otherCustomer })), /party/],
    [credit(await memo(company, { exchangeRate: 1.2 })), /exchange rates/],
    [credit(await memo(otherCompany)), /posted credits/],
    [credit(refunded), /no remaining funding balance/],
    [credit(good, { invoiceId: otherCompany.invoiceId }), /not found/],
    [credit(good, { amount: -1 }), /nonnegative/],
    // 54 is under the memo's 55 EUR and over its 50 base.
    [credit(good, { amount: 54 }), /funding/i]
  ] as [Credits[number], RegExp][]) {
    await expect(applyCredits(company, paymentId, [app])).rejects.toThrow(
      message
    );
    expect(await settlementsOf(company, paymentId)).toEqual(staged);
  }
});

test("a credit at the invoice's own rate realizes no FX when the invoice releases its rounding residual", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await controlLines(company, company.invoiceId, "Sales Invoice", [
    { amount: 0.00001 }
  ]);
  const memoId = await memo(company, { amount: 110 });
  const paymentId = await company.payment({ noApplication: true });
  await applyCredits(company, paymentId, [
    { memoId, invoiceId: company.invoiceId, amount: 100, sourceAmount: 110 }
  ]);
  expect(await settlementsOf(company, paymentId)).toMatchObject([
    { sourceAmount: 110, appliedAmount: 100.00001, fxGainLossAmount: 0 }
  ]);
});

test("a credit's last document cent is still applied after its base is used up", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  // 160.01 at 16,000 carries 0.01 of base.
  const invoiceId = await company.invoice({
    amount: 160.01 / 16000,
    rate: 16000
  });
  const memoId = await memo(company, { amount: 160.01, exchangeRate: 16000 });
  const [first, last] = [
    await company.payment({ amount: 0, rate: 16000, noApplication: true }),
    await company.payment({ amount: 0, rate: 16000, noApplication: true })
  ];
  const applied = { memoId, invoiceId };
  await applyCredits(company, first, [
    { ...applied, amount: 0.01, sourceAmount: 160 }
  ]);
  const [partial] = await settlementsOf(company, first);
  await setPayment(company, first, { status: "Posted" });
  await applyCredits(company, last, [
    {
      ...applied,
      amount: 0.01 - Number(partial!.appliedAmount),
      sourceAmount: 0.01
    }
  ]);
  const [final] = await settlementsOf(company, last);
  expect(partial).toMatchObject({ sourceAmount: 160 });
  expect(final).toMatchObject({ sourceAmount: 0.01, fxGainLossAmount: 0 });
});

const openSales = (
  f: InvoicedCompany,
  client: Parameters<typeof upsertPayment>[0]
) => getOpenSalesInvoicesForCustomer(client, f.companyId, f.customerId, "EUR");

/** Posts 1,001 settlements of 0.01 EUR (0.005 of base) of `target`: past one
 *  response page. */
const manySettlements = (
  f: InvoicedCompany,
  target: "targetSalesInvoiceId" | "targetPurchaseInvoiceId",
  targetId: string,
  paymentId: string
) =>
  seedBatch(f, (trx) =>
    sql`INSERT INTO "invoiceSettlement" ("paymentId", ${sql.ref(target)}, "sourceAmount", "appliedAmount", "sourceExchangeRate", "targetExchangeRate", "appliedDate", "companyId", "createdBy")
      SELECT ${paymentId}, ${targetId}, 0.01, 0.005, 1.1, 1.1, '2026-09-01', ${f.companyId}, 'system' FROM generate_series(1, 1001)`.execute(
      trx
    )
  );

test("the open invoices offered are the customer's own, in the payment's currency, less only what took effect", async ({
  client,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  await setInvoice(company, await company.invoice(), {
    customerId: await anotherCustomer(company)
  });
  await setInvoice(company, await company.invoice(), { currencyCode: "USD" });
  await setInvoice(company, await company.invoice(), { status: "Draft" });
  await setInvoice(company, await company.invoice(), { status: "Voided" });
  const tiny = await company.invoice({ amount: 0.0000001, rate: 100000 });
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ dateDue: "2026-10-01" })
      .where("id", "=", tiny)
      .execute()
  );

  const posted = await company.payment({
    status: "Posted",
    sourceAmount: 11,
    appliedAmount: 10
  });
  for (const status of ["Draft", "Voided"] as const)
    await setPayment(company, await company.payment(), { status });
  // Applied before settlements kept their document principal.
  await settle(company, {
    paymentId: posted,
    targetSalesInvoiceId: company.invoiceId,
    sourceAmount: null,
    appliedAmount: 10
  });
  const memoId = await memo(company);
  for (const status of ["Posted", "Draft"] as const)
    await settle(company, {
      memoId,
      appliedViaPaymentId: await company.payment({
        status,
        noApplication: true
      }),
      targetSalesInvoiceId: company.invoiceId,
      sourceAmount: 22,
      appliedAmount: 20
    });

  const result = await openSales(company, client);
  expect(result.error).toBeNull();
  expect(
    result.data?.map((i) => [i.id, i.balance, i.remainingDocument])
  ).toEqual([
    [tiny, 0, 0.01],
    // 110 − 11 − 11 − 22 EUR, and 100 − 10 − 10 − 20 of base.
    [company.invoiceId, 60, 66]
  ]);
  expect((await openSales(otherCompany, client)).data).toMatchObject([
    { id: otherCompany.invoiceId, balance: 100, remainingDocument: 110 }
  ]);
});

test("an open invoice's base is its own control lines', whatever their sign, without a void's", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  await controlLines(company, company.invoiceId, "Sales Invoice", [
    { amount: -10 },
    { amount: -90, description: "VOID: Accounts Receivable" },
    // Another kind of journal on the same invoice.
    { amount: 7, description: "Customer Deposit" }
  ]);
  await controlLines(company, company.invoiceId, "Purchase Invoice", [
    { amount: 5, description: "Accounts Receivable" }
  ]);
  const intercompany = await company.invoice({
    controlDescription: "IC Receivables"
  });
  await controlLines(company, intercompany, "Sales Invoice", [
    { amount: -100, description: "VOID: IC Receivables" }
  ]);
  const sales = await openSales(company, client);
  expect(
    Object.fromEntries(sales.data?.map((i) => [i.id, i.balance]) ?? [])
  ).toEqual({ [company.invoiceId]: 90, [intercompany]: 100 });

  const supplierId = await supplier(company);
  const bill = await purchaseInvoice(company, supplierId, [
    {},
    { amount: -10 },
    { amount: -90, description: "VOID: Accounts Payable" }
  ]);
  const icBill = await purchaseInvoice(company, supplierId, [
    { description: "IC Payables" },
    { amount: -100, description: "VOID: IC Payables" }
  ]);
  const purchases = await getOpenPurchaseInvoicesForSupplier(
    client,
    company.companyId,
    supplierId,
    "EUR"
  );
  expect(
    Object.fromEntries(purchases.data?.map((i) => [i.id, i.balance]) ?? [])
  ).toEqual({ [bill.id]: 90, [icBill.id]: 100 });
});

test("an open invoice counts its settlements and control lines past one response page", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment({
    status: "Posted",
    noApplication: true
  });
  const supplierId = await supplier(company);
  const bill = await purchaseInvoice(company, supplierId);
  await manySettlements(
    company,
    "targetSalesInvoiceId",
    company.invoiceId,
    paymentId
  );
  await manySettlements(company, "targetPurchaseInvoiceId", bill.id, paymentId);
  await controlLines(
    company,
    company.invoiceId,
    "Sales Invoice",
    Array.from({ length: 1001 }, () => ({ amount: 0.01 }))
  );
  // 100 + 10.01 − 5.005 of base, and 110 − 10.01 EUR.
  expect((await openSales(company, client)).data).toMatchObject([
    { id: company.invoiceId, balance: 105.005, remainingDocument: 99.99 }
  ]);
  const purchases = await getOpenPurchaseInvoicesForSupplier(
    client,
    company.companyId,
    supplierId,
    "EUR"
  );
  expect(purchases.data).toMatchObject([
    { id: bill.id, balance: 94.995, remainingDocument: 99.99 }
  ]);
});

test("an open invoice names the rental agreement and sales order it bills", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const [salesOrderId, rentalAgreementId, locationId] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID()
  ];
  const document = {
    customerId: company.customerId,
    currencyCode: "EUR",
    companyId: company.companyId,
    createdBy: "system"
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({ ...document, id: salesOrderId, salesOrderId })
      .execute();
    await trx
      .insertInto("location")
      .values(locationOf({ companyId: company.companyId }, locationId))
      .execute();
    await trx
      .insertInto("rentalAgreement")
      .values({
        ...document,
        id: rentalAgreementId,
        rentalAgreementId,
        locationId,
        discountRate: 0,
        startDate: "2026-09-01",
        status: "Active"
      })
      .execute();
    await trx
      .updateTable("salesInvoiceLine")
      .set({ salesOrderId, rentalAgreementId })
      .where("invoiceId", "=", company.invoiceId)
      .execute();
  });
  expect((await openSales(company, client)).data).toMatchObject([
    {
      salesOrderIds: [salesOrderId],
      rentalAgreementIds: [rentalAgreementId],
      customerContractIds: []
    }
  ]);
});

test("on-account credit is the party's own posted cash, spent only by posted payments, with deposits kept apart", async ({
  client,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const party = {
    paymentType: "Receipt" as const,
    customerId: company.customerId
  };
  const credit = (owner: InvoicedCompany = company) =>
    owner.payment({ status: "Posted", noApplication: true });
  await setPayment(company, await credit(), {
    customerId: await anotherCustomer(company)
  });
  await setPayment(company, await credit(), { status: "Draft" });
  await setPayment(company, await credit(), { status: "Voided" });
  await setPayment(company, await credit(), { paymentType: "Disbursement" });
  await credit(otherCompany);
  const usd = await company.payment({
    status: "Posted",
    amount: 7,
    rate: 1,
    noApplication: true
  });
  await setPayment(company, usd, { currencyCode: "USD" });

  const prior = await credit();
  await settle(company, {
    paymentId: await company.payment({
      status: "Posted",
      amount: 0,
      rate: 1.2,
      noApplication: true
    }),
    sourcePaymentId: prior,
    targetSalesInvoiceId: company.invoiceId,
    sourceAmount: 55,
    appliedAmount: 40,
    fxGainLossAmount: 10
  });
  await settle(company, {
    paymentId: await company.payment({ amount: 0, noApplication: true }),
    sourcePaymentId: prior,
    targetSalesInvoiceId: company.invoiceId,
    sourceAmount: 50,
    appliedAmount: 45
  });
  const salesOrderId = crypto.randomUUID();
  await seedBatch(company, (trx) =>
    trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-DEPOSIT",
        customerId: company.customerId,
        currencyCode: "EUR",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute()
  );
  const deposit = await credit();
  await setPayment(company, deposit, { salesOrderId, totalAmount: 22 });

  const result = await getAvailableOnAccountCreditSources(
    client,
    company.companyId,
    party,
    "EUR"
  );
  expect(result.error).toBeNull();
  // Posted use took 55 EUR and 40 + 10 FX of base; the Draft's took none.
  expect(result.data).toMatchObject({
    availableDocumentAmount: 55,
    availableBaseAmount: 50
  });
  expect(
    Object.fromEntries(
      result.data!.sources.map((s) => [
        s.paymentId,
        [s.remainingDocument, s.remainingBase, s.scope ?? null]
      ])
    )
  ).toEqual({
    [prior]: [55, 50, null],
    [deposit]: [
      22,
      20,
      { type: "salesOrder", id: salesOrderId, readableId: "SO-DEPOSIT" }
    ]
  });
  expect(
    await getAvailableOnAccountCredit(client, company.companyId, party)
  ).toBe(57);
  expect(
    await getAvailableOnAccountCreditSources(
      client,
      company.companyId,
      party,
      "GBP"
    )
  ).toMatchObject({
    data: null,
    error: { message: expect.stringMatching(/decimal places/) }
  });
});

test("on-account credit counts its payments and what they paid past one response page", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const party = {
    paymentType: "Receipt" as const,
    customerId: company.customerId
  };
  const template = await company.payment({
    status: "Posted",
    amount: 11,
    noApplication: true
  });
  await seedBatch(company, (trx) =>
    sql`INSERT INTO "payment" ("paymentId", "paymentType", "customerId", "paymentDate", "postingDate", "currencyCode", "totalAmount", "exchangeRate", "bankAccount", "status", "companyId", "createdBy")
          SELECT "paymentId" || n, "paymentType", "customerId", "paymentDate", "postingDate", "currencyCode", "totalAmount", "exchangeRate", "bankAccount", "status", "companyId", "createdBy"
          FROM "payment", generate_series(1, 1000) AS n WHERE "id" = ${template}`.execute(
      trx
    )
  );
  const spent = await company.payment({
    status: "Posted",
    amount: 11,
    rate: 1.1,
    noApplication: true
  });
  await manySettlements(
    company,
    "targetSalesInvoiceId",
    company.invoiceId,
    spent
  );
  const result = await getAvailableOnAccountCreditSources(
    client,
    company.companyId,
    party,
    "EUR"
  );
  expect(result.data?.sources).toHaveLength(1002);
  // 1,001 of 11 EUR, and 11 − 10.01 of the last.
  expect(result.data?.availableDocumentAmount).toBe(11011.99);
});

test("a memo's credit is reserved by other Drafts, not by voided payments or the caller's own, and by its refunds", async ({
  client,
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const available = (excludePaymentId?: string) =>
    getAvailableCreditsForParty(
      client,
      company.companyId,
      { side: "sales", customerId: company.customerId },
      excludePaymentId,
      "EUR"
    );
  const memoId = await memo(company);
  await memo(otherCompany);
  await memo(company, { customerId: await anotherCustomer(company) });
  await memo(company, { currencyCode: "USD" });
  await memo(company, { direction: "Debit" });
  await memo(company, { status: "Draft" });
  await memo(company, { status: "Voided" });
  const staged = async (
    status: "Draft" | "Voided",
    sourceAmount: number,
    appliedAmount: number
  ) => {
    const paymentId = await company.payment({ noApplication: true });
    await setPayment(company, paymentId, { status });
    await settle(company, {
      memoId,
      appliedViaPaymentId: paymentId,
      targetSalesInvoiceId: company.invoiceId,
      sourceAmount,
      appliedAmount
    });
    return paymentId;
  };
  await staged("Draft", 11, 10);
  await staged("Voided", 22, 20);
  const own = await staged("Draft", 11, 10);
  const expected = { id: memoId, amount: 50 };
  expect((await available(own)).data).toMatchObject([
    { ...expected, remaining: 40, remainingDocument: 44 }
  ]);
  expect((await available()).data).toMatchObject([
    { ...expected, remaining: 30, remainingDocument: 33 }
  ]);

  // The refund's 2.4 of FX is the cash's, not the memo's carrying base.
  const refund = await company.payment({
    status: "Posted",
    noApplication: true
  });
  await setPayment(company, refund, { paymentType: "Disbursement" });
  await settle(company, {
    paymentId: refund,
    targetMemoId: memoId,
    sourceAmount: 22,
    appliedAmount: 20,
    fxGainLossAmount: 2.4
  });
  expect((await available(own)).data).toMatchObject([
    { ...expected, remaining: 20, remainingDocument: 22 }
  ]);
});

test("changing a draft payment to a supplier clears its customer", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const id = await company.payment({ noApplication: true });
  const supplierId = await supplier(company);
  const saved = await upsertPayment(client, {
    id,
    companyId: company.companyId,
    updatedBy: "system",
    paymentType: "Receipt",
    supplierId,
    paymentDate: "2026-09-07",
    currencyCode: "EUR",
    exchangeRate: 1,
    totalAmount: 10,
    bankAccount: company.account("bank")
  });
  expect(saved.error).toBeNull();
  expect(
    await db
      .selectFrom("payment")
      .select(["customerId", "supplierId"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).toEqual({ customerId: null, supplierId });
});

// A memo's id reaches the reader from the URL, and the service role reads
// every company: the company filter is what keeps another company's out.
test("a memo's applications are its own company's, and one applied through a payment counts once the payment posts", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const otherCompany = await createInvoicedCompany(db);
  const memoId = await memo(company);
  const apply = (f: InvoicedCompany, appliedAmount: number, via?: string) =>
    settle(f, {
      memoId,
      appliedViaPaymentId: via,
      targetSalesInvoiceId: f.invoiceId,
      sourceAmount: appliedAmount,
      appliedAmount
    });
  await apply(company, 1);
  for (const [status, amount] of [
    ["Posted", 2],
    ["Draft", 3]
  ] as const)
    await apply(
      company,
      amount,
      await company.payment({ status, noApplication: true })
    );
  // Another company's rows under this memo's id, and a credit applied
  // through another company's posted payment, are not this memo's.
  await apply(otherCompany, 4);
  await apply(
    company,
    5,
    await otherCompany.payment({ status: "Posted", noApplication: true })
  );

  const result = await getMemoApplications(client, company.companyId, memoId);

  expect(result.error).toBeNull();
  expect(
    result.data
      ?.map((row) => [row.appliedAmount, row.target.id])
      .sort(([a], [b]) => Number(a) - Number(b))
  ).toEqual([
    [1, company.invoiceId],
    [2, company.invoiceId]
  ]);
});
