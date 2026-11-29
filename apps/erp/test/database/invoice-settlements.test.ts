// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a Draft payment may be applied to and funded from, and what the payment
// composer offers. The allocation arithmetic is tested in
// `packages/utils/src/payment-funding.test.ts`; these run the rows it is given.
import type { KyselyDatabase } from "@carbon/database/client";
import { sql, type Insertable, type Transaction } from "kysely";
import { expect } from "vitest";
import {
  applyCreditsToInvoices,
  getAvailableCreditsForParty,
  getAvailableOnAccountCredit,
  getAvailableOnAccountCreditSources,
  getOpenPurchaseInvoicesForSupplier,
  getOpenSalesInvoicesForCustomer,
  replaceInvoiceSettlements,
  upsertPayment
} from "~/modules/invoicing/invoicing.service";
import { databaseTest } from "./fixtures/local-database";
import { postgrestTest } from "./fixtures/local-supabase";
import { paymentFixture } from "./fixtures/payment";

type Fixture = Awaited<ReturnType<typeof paymentFixture>>;
type Applications = Parameters<
  typeof replaceInvoiceSettlements
>[1]["applications"];
type Credits = Parameters<typeof applyCreditsToInvoices>[1]["applications"];
type Settlement = Insertable<KyselyDatabase["invoiceSettlement"]>;

/** Writes rows in any state, as earlier postings left them. */
const seed = <T>(
  f: Fixture,
  write: (trx: Transaction<KyselyDatabase>) => Promise<T>
) =>
  f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    return write(trx);
  });

const setPayment = (
  f: Fixture,
  id: string,
  set: Partial<Insertable<KyselyDatabase["payment"]>>
) =>
  seed(f, (trx) =>
    trx.updateTable("payment").set(set).where("id", "=", id).execute()
  );

const setInvoice = (
  f: Fixture,
  id: string,
  set: Partial<Insertable<KyselyDatabase["salesInvoice"]>>
) =>
  seed(f, (trx) =>
    trx.updateTable("salesInvoice").set(set).where("id", "=", id).execute()
  );

const supplier = (f: Fixture) =>
  f.db
    .insertInto("supplier")
    .values({ name: `${f.companyId} supplier`, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow()
    .then(({ id }) => id);

const anotherCustomer = (f: Fixture) =>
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
  f: Fixture,
  supplierId: string,
  control: { amount?: number; description?: string }[] = [{}]
) {
  const interaction = await f.db
    .insertInto("supplierInteraction")
    .values({ supplierId, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const id = crypto.randomUUID();
  await seed(f, async (trx) => {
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
  f: Fixture,
  documentId: string,
  sourceType: "Sales Invoice" | "Purchase Invoice",
  lines: { amount?: number; description?: string }[]
) {
  const period = await f.db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await seed(f, async (trx) => {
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
  f: Fixture,
  overrides: Partial<Insertable<KyselyDatabase["memo"]>> = {}
) {
  const id = crypto.randomUUID();
  await seed(f, (trx) =>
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
  f: Fixture,
  values: Omit<
    Settlement,
    | "companyId"
    | "createdBy"
    | "appliedDate"
    | "sourceExchangeRate"
    | "targetExchangeRate"
  >
) =>
  seed(f, (trx) =>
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

const settlementsOf = (f: Fixture, paymentId: string) =>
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
  f: Fixture,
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

const replace = (f: Fixture, paymentId: string, applications: Applications) =>
  replaceInvoiceSettlements(f.db, {
    paymentId,
    companyId: f.companyId,
    createdBy: "system",
    applications
  });

const applyCredits = (f: Fixture, paymentId: string, applications: Credits) =>
  applyCreditsToInvoices(f.db, {
    paymentId,
    companyId: f.companyId,
    createdBy: "system",
    side: "sales",
    appliedDate: "2026-09-07",
    applications
  });

databaseTest(
  "a payment's application takes its base principal and realized FX from the invoice and payment rows",
  async () => {
    const f = await paymentFixture();
    try {
      // 110 EUR at 1.2 is 91.66667 paid against 100 billed: FX −8.33333.
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await replace(f, paymentId, [application(f)]);
      expect(await settlementsOf(f, paymentId)).toEqual([
        {
          paymentId,
          sourcePaymentId: null,
          memoId: null,
          appliedViaPaymentId: null,
          targetSalesInvoiceId: f.invoiceId,
          targetPurchaseInvoiceId: null,
          targetMemoId: null,
          sourceAmount: 110,
          appliedAmount: 100,
          fxGainLossAmount: -8.33333,
          sourceExchangeRate: 1.2,
          targetExchangeRate: 1.1
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a supplier payment gives FX the opposite sign and pays the recorded payable",
  async () => {
    const f = await paymentFixture();
    try {
      const supplierId = await supplier(f);
      const invoice = await purchaseInvoice(f, supplierId, [
        { amount: 100.00001 }
      ]);
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await setPayment(f, paymentId, {
        paymentType: "Disbursement",
        customerId: null,
        supplierId
      });
      await replace(f, paymentId, [
        application(f, {
          targetSalesInvoiceId: undefined,
          targetPurchaseInvoiceId: invoice.id
        })
      ]);
      expect(await settlementsOf(f, paymentId)).toMatchObject([
        {
          targetSalesInvoiceId: null,
          targetPurchaseInvoiceId: invoice.id,
          sourceAmount: 110,
          appliedAmount: 100.00001,
          fxGainLossAmount: 8.33334
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a refused application leaves the payment's staged applications as they were",
  async () => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await replace(f, paymentId, [application(f)]);
      const staged = await settlementsOf(f, paymentId);
      const otherCustomer = await anotherCustomer(f);
      const invoiceThat = async (
        set: Parameters<typeof setInvoice>[2]
      ): Promise<Applications[number]> => {
        const id = await f.invoice();
        await setInvoice(f, id, set);
        return application(f, { targetSalesInvoiceId: id });
      };
      const bill = await purchaseInvoice(f, await supplier(f));
      const refused: [Applications[number], RegExp][] = [
        [application(f, { targetExchangeRate: 2 }), /target exchange rate/i],
        [application(f, { sourceExchangeRate: 2 }), /source exchange rate/i],
        [
          application(f, { sourcePaymentId: paymentId } as never),
          /server-authoritative/
        ],
        [
          application(f, { fxGainLossAmount: 50 } as never),
          /server-authoritative/
        ],
        [application(f, { memoId: "memo" }), /server-authoritative/],
        [
          application(f, { sourceAmount: 0.015, appliedAmount: 0.01364 }),
          /precision/
        ],
        [application(f, { sourceAmount: 110.01 }), /./],
        [
          application(f, { targetSalesInvoiceId: other.invoiceId }),
          /not found/
        ],
        [await invoiceThat({ customerId: otherCustomer }), /same party/],
        [await invoiceThat({ currencyCode: "USD" }), /currency must match/],
        [await invoiceThat({ status: "Draft" }), /not open/],
        [await invoiceThat({ status: "Voided" }), /not open/],
        [
          application(f, {
            targetSalesInvoiceId: undefined,
            targetPurchaseInvoiceId: bill.id
          }),
          /same-side/
        ],
        [
          application(f, {
            targetSalesInvoiceId: undefined,
            targetMemoId: await memo(f)
          }),
          /same-side/
        ]
      ];
      for (const [app, message] of refused) {
        await expect(replace(f, paymentId, [app])).rejects.toThrow(message);
        expect(await settlementsOf(f, paymentId)).toEqual(staged);
      }

      await setPayment(f, paymentId, { currencyCode: "GBP" });
      await setInvoice(f, f.invoiceId, { currencyCode: "GBP" });
      await expect(replace(f, paymentId, [application(f)])).rejects.toThrow(
        /decimal places/
      );
      await setPayment(f, paymentId, { currencyCode: "EUR", status: "Posted" });
      await expect(replace(f, paymentId, [])).rejects.toThrow(/Draft/);
      await setPayment(f, paymentId, { status: "Draft" });
      await expect(
        replaceInvoiceSettlements(other.db, {
          paymentId,
          companyId: other.companyId,
          createdBy: "system",
          applications: []
        })
      ).rejects.toThrow("Payment not found");
      expect(await settlementsOf(f, paymentId)).toEqual(staged);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a payment draws credit only from the same customer's posted receipts in its currency",
  async () => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const otherCustomer = await anotherCustomer(f);
      const credit = (owner: Fixture = f) =>
        owner.payment({ status: "Posted", noApplication: true });
      await setPayment(f, await credit(), { customerId: otherCustomer });
      await setPayment(f, await credit(), { currencyCode: "USD" });
      await setPayment(f, await credit(), { status: "Draft" });
      await setPayment(f, await credit(), { status: "Voided" });
      await setPayment(f, await credit(), { paymentType: "Disbursement" });
      await credit(other);

      const paymentId = await f.payment({
        amount: 0,
        rate: 1.2,
        noApplication: true
      });
      await expect(replace(f, paymentId, [application(f)])).rejects.toThrow(
        `Insufficient payment funding for target: ${f.invoiceId}`
      );

      const prior = await credit();
      // A Draft payment's use of the credit does not reserve it.
      const draft = await f.payment({
        amount: 0,
        invoiceId: await f.invoice(),
        sourcePaymentId: prior
      });
      await replace(f, paymentId, [application(f)]);
      expect(await settlementsOf(f, paymentId)).toMatchObject([
        {
          sourcePaymentId: prior,
          sourceExchangeRate: 1.1,
          sourceAmount: 110,
          appliedAmount: 100,
          fxGainLossAmount: 0
        }
      ]);

      await setPayment(f, draft, { status: "Posted" });
      await expect(replace(f, paymentId, [application(f)])).rejects.toThrow(
        "Insufficient payment funding"
      );
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a cent whose base rounds to zero keeps its document principal",
  async () => {
    const f = await paymentFixture();
    try {
      const invoiceId = await f.invoice({ amount: 0.0000001, rate: 100000 });
      const paymentId = await f.payment({
        amount: 0.01,
        rate: 100000,
        noApplication: true
      });
      await replace(f, paymentId, [
        application(f, {
          targetSalesInvoiceId: invoiceId,
          sourceAmount: 0.01,
          appliedAmount: 0,
          sourceExchangeRate: 100000,
          targetExchangeRate: 100000
        })
      ]);
      expect(await settlementsOf(f, paymentId)).toMatchObject([
        { sourceAmount: 0.01, appliedAmount: 0 }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "cash beside a staged credit is refused once the credit's memo is voided",
  async () => {
    const f = await paymentFixture();
    try {
      const memoId = await memo(f, { amount: 11 });
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await applyCredits(f, paymentId, [
        { memoId, invoiceId: f.invoiceId, amount: 10, sourceAmount: 11 }
      ]);
      // The credit's 11 EUR of the invoice's 110 are taken.
      await expect(replace(f, paymentId, [application(f)])).rejects.toThrow();
      const rest = application(f, { sourceAmount: 99, appliedAmount: 90 });
      await replace(f, paymentId, [rest]);
      const staged = await settlementsOf(f, paymentId);
      expect(staged).toHaveLength(2);

      await seed(f, (trx) =>
        trx
          .updateTable("memo")
          .set({ status: "Voided" })
          .where("id", "=", memoId)
          .execute()
      );
      await expect(replace(f, paymentId, [rest])).rejects.toThrow(
        "Staged applications must use a posted credit memo"
      );
      expect(await settlementsOf(f, paymentId)).toEqual(staged);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a supplier prepayment funds only the invoices that bill its order",
  async () => {
    const f = await paymentFixture();
    try {
      const supplierId = await supplier(f);
      const invoice = await purchaseInvoice(f, supplierId);
      const [own, another] = [crypto.randomUUID(), crypto.randomUUID()];
      await f.db
        .insertInto("purchaseOrder")
        .values(
          [own, another].map((id) => ({
            id,
            purchaseOrderId: id,
            supplierId,
            supplierInteractionId: invoice.interactionId,
            currencyCode: "EUR",
            exchangeRate: 1.1,
            companyId: f.companyId,
            createdBy: "system",
            status: "To Receive and Invoice" as const
          }))
        )
        .execute();
      const billsOrder = (purchaseOrderId: string) =>
        seed(f, (trx) =>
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
        const id = await f.payment({
          status,
          amount: purchaseOrderId ? 110 : 0,
          noApplication: true
        });
        await setPayment(f, id, {
          paymentType: "Disbursement",
          customerId: null,
          supplierId,
          purchaseOrderId
        });
        return id;
      };
      const app = application(f, {
        targetSalesInvoiceId: undefined,
        targetPurchaseInvoiceId: invoice.id,
        sourceExchangeRate: 1.1
      });

      const prepayment = await disbursement("Posted", own);
      const paymentId = await disbursement("Draft", null);
      await billsOrder(another);
      await expect(replace(f, paymentId, [app])).rejects.toThrow(
        `Insufficient payment funding for target: ${invoice.id}`
      );
      const direct = await disbursement("Draft", own);
      await expect(replace(f, direct, [app])).rejects.toThrow(
        `A prepayment for ${own} can only be applied to that order's invoices`
      );
      expect(await settlementsOf(f, direct)).toEqual([]);

      await billsOrder(own);
      await replace(f, paymentId, [app]);
      expect(await settlementsOf(f, paymentId)).toMatchObject([
        { sourcePaymentId: prepayment, sourceAmount: 110, appliedAmount: 100 }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a refund pays back its memo's exact principal, with FX in the direction of the cash",
  async () => {
    const f = await paymentFixture();
    try {
      const supplierId = await supplier(f);
      // 55 EUR at 1.25 is 44 of cash against 50 carried.
      for (const [party, fxGainLossAmount] of [
        [{ customerId: f.customerId, supplierId: null }, 6],
        [{ customerId: null, supplierId }, -6]
      ] as const) {
        const memoId = await memo(f, {
          ...party,
          direction: party.customerId ? "Credit" : "Debit"
        });
        const paymentId = await f.payment({
          amount: 55,
          rate: 1.25,
          noApplication: true
        });
        await setPayment(f, paymentId, {
          ...party,
          paymentType: party.customerId ? "Disbursement" : "Receipt"
        });
        await replace(f, paymentId, [
          application(f, {
            targetSalesInvoiceId: undefined,
            targetMemoId: memoId,
            sourceAmount: 55,
            sourceExchangeRate: 1.25,
            appliedAmount: 50
          })
        ]);
        expect(await settlementsOf(f, paymentId)).toMatchObject([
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
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a supplier refund is refused for another party, currency, direction or unposted memo, for adjustments, and beyond the memo",
  async () => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const supplierId = await supplier(f);
      const debit = (overrides: Parameters<typeof memo>[1] = {}) =>
        memo(f, {
          customerId: null,
          supplierId,
          direction: "Debit",
          ...overrides
        });
      const otherSupplier = await f.db
        .insertInto("supplier")
        .values({
          name: "Another supplier",
          readableId: "SUP-ANOTHER",
          companyId: f.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const paymentId = await f.payment({
        amount: 100,
        rate: 1.25,
        noApplication: true
      });
      await setPayment(f, paymentId, { customerId: null, supplierId });
      const refund = (
        targetMemoId: string | undefined,
        overrides: Partial<Applications[number]> = {}
      ) =>
        application(f, {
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
        [refund(await memo(other)), /not found in this company/],
        [refund(good, { discountAmount: 1 }), /without adjustments/],
        [refund(good, { writeOffAmount: 1 }), /without adjustments/],
        [refund(good, { sourceAmount: 56 }), /./],
        [
          refund(undefined, {
            targetPurchaseInvoiceId: (await purchaseInvoice(f, supplierId)).id
          }),
          /without adjustments/
        ]
      ] as [Applications[number], RegExp][]) {
        await expect(replace(f, paymentId, [app])).rejects.toThrow(message);
        expect(await settlementsOf(f, paymentId)).toEqual([]);
      }
      await replace(f, paymentId, [refund(good)]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a credit applied to an invoice keeps the memo's exact document principal",
  async () => {
    const f = await paymentFixture();
    try {
      const memoId = await memo(f);
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await applyCredits(f, paymentId, [
        { memoId, invoiceId: f.invoiceId, amount: 50 }
      ]);
      expect(await settlementsOf(f, paymentId)).toEqual([
        {
          paymentId: null,
          sourcePaymentId: null,
          memoId,
          appliedViaPaymentId: paymentId,
          targetSalesInvoiceId: f.invoiceId,
          targetPurchaseInvoiceId: null,
          targetMemoId: null,
          sourceAmount: 55,
          appliedAmount: 50,
          fxGainLossAmount: 0,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.1
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a refused credit leaves the payment's staged credits as they were",
  async () => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const otherCustomer = await anotherCustomer(f);
      const good = await memo(f);
      const paymentId = await f.payment({ rate: 1.2, noApplication: true });
      await applyCredits(f, paymentId, [
        { memoId: good, invoiceId: f.invoiceId, amount: 50 }
      ]);
      const staged = await settlementsOf(f, paymentId);

      const refunded = await memo(f);
      const refund = await f.payment({ status: "Posted", noApplication: true });
      await setPayment(f, refund, { paymentType: "Disbursement" });
      await settle(f, {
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
        invoiceId: f.invoiceId,
        amount: 50,
        ...overrides
      });
      for (const [app, message] of [
        [credit(await memo(f, { status: "Draft" })), /posted credits/],
        [credit(await memo(f, { direction: "Debit" })), /direction/],
        [credit(await memo(f, { currencyCode: "USD" })), /currency/],
        [credit(await memo(f, { customerId: otherCustomer })), /party/],
        [credit(await memo(f, { exchangeRate: 1.2 })), /exchange rates/],
        [credit(await memo(other)), /posted credits/],
        [credit(refunded), /no remaining funding balance/],
        [credit(good, { invoiceId: other.invoiceId }), /not found/],
        [credit(good, { amount: -1 }), /nonnegative/],
        // 54 is under the memo's 55 EUR and over its 50 base.
        [credit(good, { amount: 54 }), /funding/i]
      ] as [Credits[number], RegExp][]) {
        await expect(applyCredits(f, paymentId, [app])).rejects.toThrow(
          message
        );
        expect(await settlementsOf(f, paymentId)).toEqual(staged);
      }
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a credit at the invoice's own rate realizes no FX when the invoice releases its rounding residual",
  async () => {
    const f = await paymentFixture();
    try {
      await controlLines(f, f.invoiceId, "Sales Invoice", [
        { amount: 0.00001 }
      ]);
      const memoId = await memo(f, { amount: 110 });
      const paymentId = await f.payment({ noApplication: true });
      await applyCredits(f, paymentId, [
        { memoId, invoiceId: f.invoiceId, amount: 100, sourceAmount: 110 }
      ]);
      expect(await settlementsOf(f, paymentId)).toMatchObject([
        { sourceAmount: 110, appliedAmount: 100.00001, fxGainLossAmount: 0 }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a credit's last document cent is still applied after its base is used up",
  async () => {
    const f = await paymentFixture();
    try {
      // 160.01 at 16,000 carries 0.01 of base.
      const invoiceId = await f.invoice({
        amount: 160.01 / 16000,
        rate: 16000
      });
      const memoId = await memo(f, { amount: 160.01, exchangeRate: 16000 });
      const [first, last] = [
        await f.payment({ amount: 0, rate: 16000, noApplication: true }),
        await f.payment({ amount: 0, rate: 16000, noApplication: true })
      ];
      const applied = { memoId, invoiceId };
      await applyCredits(f, first, [
        { ...applied, amount: 0.01, sourceAmount: 160 }
      ]);
      const [partial] = await settlementsOf(f, first);
      await setPayment(f, first, { status: "Posted" });
      await applyCredits(f, last, [
        {
          ...applied,
          amount: 0.01 - Number(partial!.appliedAmount),
          sourceAmount: 0.01
        }
      ]);
      const [final] = await settlementsOf(f, last);
      expect(partial).toMatchObject({ sourceAmount: 160 });
      expect(final).toMatchObject({ sourceAmount: 0.01, fxGainLossAmount: 0 });
    } finally {
      await f.cleanup();
    }
  }
);

const openSales = (f: Fixture, client: Parameters<typeof upsertPayment>[0]) =>
  getOpenSalesInvoicesForCustomer(client, f.companyId, f.customerId, "EUR");

/** Posts 1,001 settlements of 0.01 EUR (0.005 of base) of `target`: past one
 *  response page. */
const manySettlements = (
  f: Fixture,
  target: "targetSalesInvoiceId" | "targetPurchaseInvoiceId",
  targetId: string,
  paymentId: string
) =>
  seed(f, (trx) =>
    sql`INSERT INTO "invoiceSettlement" ("paymentId", ${sql.ref(target)}, "sourceAmount", "appliedAmount", "sourceExchangeRate", "targetExchangeRate", "appliedDate", "companyId", "createdBy")
      SELECT ${paymentId}, ${targetId}, 0.01, 0.005, 1.1, 1.1, '2026-09-01', ${f.companyId}, 'system' FROM generate_series(1, 1001)`.execute(
      trx
    )
  );

postgrestTest(
  "the open invoices offered are the customer's own, in the payment's currency, less only what took effect",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      await setInvoice(f, await f.invoice(), {
        customerId: await anotherCustomer(f)
      });
      await setInvoice(f, await f.invoice(), { currencyCode: "USD" });
      await setInvoice(f, await f.invoice(), { status: "Draft" });
      await setInvoice(f, await f.invoice(), { status: "Voided" });
      const tiny = await f.invoice({ amount: 0.0000001, rate: 100000 });
      await seed(f, (trx) =>
        trx
          .updateTable("salesInvoice")
          .set({ dateDue: "2026-10-01" })
          .where("id", "=", tiny)
          .execute()
      );

      const posted = await f.payment({
        status: "Posted",
        sourceAmount: 11,
        appliedAmount: 10
      });
      for (const status of ["Draft", "Voided"] as const)
        await setPayment(f, await f.payment(), { status });
      // Applied before settlements kept their document principal.
      await settle(f, {
        paymentId: posted,
        targetSalesInvoiceId: f.invoiceId,
        sourceAmount: null,
        appliedAmount: 10
      });
      const memoId = await memo(f);
      for (const status of ["Posted", "Draft"] as const)
        await settle(f, {
          memoId,
          appliedViaPaymentId: await f.payment({ status, noApplication: true }),
          targetSalesInvoiceId: f.invoiceId,
          sourceAmount: 22,
          appliedAmount: 20
        });

      const result = await openSales(f, client);
      expect(result.error).toBeNull();
      expect(
        result.data?.map((i) => [i.id, i.balance, i.remainingDocument])
      ).toEqual([
        [tiny, 0, 0.01],
        // 110 − 11 − 11 − 22 EUR, and 100 − 10 − 10 − 20 of base.
        [f.invoiceId, 60, 66]
      ]);
      expect((await openSales(other, client)).data).toMatchObject([
        { id: other.invoiceId, balance: 100, remainingDocument: 110 }
      ]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

postgrestTest(
  "an open invoice's base is its own control lines', whatever their sign, without a void's",
  async (client) => {
    const f = await paymentFixture();
    try {
      await controlLines(f, f.invoiceId, "Sales Invoice", [
        { amount: -10 },
        { amount: -90, description: "VOID: Accounts Receivable" },
        // Another kind of journal on the same invoice.
        { amount: 7, description: "Customer Deposit" }
      ]);
      await controlLines(f, f.invoiceId, "Purchase Invoice", [
        { amount: 5, description: "Accounts Receivable" }
      ]);
      const intercompany = await f.invoice({
        controlDescription: "IC Receivables"
      });
      await controlLines(f, intercompany, "Sales Invoice", [
        { amount: -100, description: "VOID: IC Receivables" }
      ]);
      const sales = await openSales(f, client);
      expect(
        Object.fromEntries(sales.data?.map((i) => [i.id, i.balance]) ?? [])
      ).toEqual({ [f.invoiceId]: 90, [intercompany]: 100 });

      const supplierId = await supplier(f);
      const bill = await purchaseInvoice(f, supplierId, [
        {},
        { amount: -10 },
        { amount: -90, description: "VOID: Accounts Payable" }
      ]);
      const icBill = await purchaseInvoice(f, supplierId, [
        { description: "IC Payables" },
        { amount: -100, description: "VOID: IC Payables" }
      ]);
      const purchases = await getOpenPurchaseInvoicesForSupplier(
        client,
        f.companyId,
        supplierId,
        "EUR"
      );
      expect(
        Object.fromEntries(purchases.data?.map((i) => [i.id, i.balance]) ?? [])
      ).toEqual({ [bill.id]: 90, [icBill.id]: 100 });
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "an open invoice counts its settlements and control lines past one response page",
  async (client) => {
    const f = await paymentFixture();
    try {
      const paymentId = await f.payment({
        status: "Posted",
        noApplication: true
      });
      const supplierId = await supplier(f);
      const bill = await purchaseInvoice(f, supplierId);
      await manySettlements(f, "targetSalesInvoiceId", f.invoiceId, paymentId);
      await manySettlements(f, "targetPurchaseInvoiceId", bill.id, paymentId);
      await controlLines(
        f,
        f.invoiceId,
        "Sales Invoice",
        Array.from({ length: 1001 }, () => ({ amount: 0.01 }))
      );
      // 100 + 10.01 − 5.005 of base, and 110 − 10.01 EUR.
      expect((await openSales(f, client)).data).toMatchObject([
        { id: f.invoiceId, balance: 105.005, remainingDocument: 99.99 }
      ]);
      const purchases = await getOpenPurchaseInvoicesForSupplier(
        client,
        f.companyId,
        supplierId,
        "EUR"
      );
      expect(purchases.data).toMatchObject([
        { id: bill.id, balance: 94.995, remainingDocument: 99.99 }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "an open invoice names the rental agreement and sales order it bills",
  async (client) => {
    const f = await paymentFixture();
    try {
      const [salesOrderId, rentalAgreementId, locationId] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID()
      ];
      const document = {
        customerId: f.customerId,
        currencyCode: "EUR",
        companyId: f.companyId,
        createdBy: "system"
      };
      await seed(f, async (trx) => {
        await trx
          .insertInto("salesOrder")
          .values({ ...document, id: salesOrderId, salesOrderId })
          .execute();
        await trx
          .insertInto("location")
          .values({
            id: locationId,
            name: "Headquarters",
            addressLine1: "1 Main St",
            city: "Springfield",
            postalCode: "00000",
            timezone: "America/New_York",
            companyId: f.companyId,
            createdBy: "system"
          })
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
          .where("invoiceId", "=", f.invoiceId)
          .execute();
      });
      expect((await openSales(f, client)).data).toMatchObject([
        {
          salesOrderIds: [salesOrderId],
          rentalAgreementIds: [rentalAgreementId],
          customerContractIds: []
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "on-account credit is the party's own posted cash, spent only by posted payments, with deposits kept apart",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const party = {
        paymentType: "Receipt" as const,
        customerId: f.customerId
      };
      const credit = (owner: Fixture = f) =>
        owner.payment({ status: "Posted", noApplication: true });
      await setPayment(f, await credit(), {
        customerId: await anotherCustomer(f)
      });
      await setPayment(f, await credit(), { status: "Draft" });
      await setPayment(f, await credit(), { status: "Voided" });
      await setPayment(f, await credit(), { paymentType: "Disbursement" });
      await credit(other);
      const usd = await f.payment({
        status: "Posted",
        amount: 7,
        rate: 1,
        noApplication: true
      });
      await setPayment(f, usd, { currencyCode: "USD" });

      const prior = await credit();
      await settle(f, {
        paymentId: await f.payment({
          status: "Posted",
          amount: 0,
          rate: 1.2,
          noApplication: true
        }),
        sourcePaymentId: prior,
        targetSalesInvoiceId: f.invoiceId,
        sourceAmount: 55,
        appliedAmount: 40,
        fxGainLossAmount: 10
      });
      await settle(f, {
        paymentId: await f.payment({ amount: 0, noApplication: true }),
        sourcePaymentId: prior,
        targetSalesInvoiceId: f.invoiceId,
        sourceAmount: 50,
        appliedAmount: 45
      });
      const salesOrderId = crypto.randomUUID();
      await seed(f, (trx) =>
        trx
          .insertInto("salesOrder")
          .values({
            id: salesOrderId,
            salesOrderId: "SO-DEPOSIT",
            customerId: f.customerId,
            currencyCode: "EUR",
            companyId: f.companyId,
            createdBy: "system"
          })
          .execute()
      );
      const deposit = await credit();
      await setPayment(f, deposit, { salesOrderId, totalAmount: 22 });

      const result = await getAvailableOnAccountCreditSources(
        client,
        f.companyId,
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
        await getAvailableOnAccountCredit(client, f.companyId, party)
      ).toBe(57);
      expect(
        await getAvailableOnAccountCreditSources(
          client,
          f.companyId,
          party,
          "GBP"
        )
      ).toMatchObject({
        data: null,
        error: { message: expect.stringMatching(/decimal places/) }
      });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

postgrestTest(
  "on-account credit counts its payments and what they paid past one response page",
  async (client) => {
    const f = await paymentFixture();
    try {
      const party = {
        paymentType: "Receipt" as const,
        customerId: f.customerId
      };
      const template = await f.payment({
        status: "Posted",
        amount: 11,
        noApplication: true
      });
      await seed(f, (trx) =>
        sql`INSERT INTO "payment" ("paymentId", "paymentType", "customerId", "paymentDate", "postingDate", "currencyCode", "totalAmount", "exchangeRate", "bankAccount", "status", "companyId", "createdBy")
          SELECT "paymentId" || n, "paymentType", "customerId", "paymentDate", "postingDate", "currencyCode", "totalAmount", "exchangeRate", "bankAccount", "status", "companyId", "createdBy"
          FROM "payment", generate_series(1, 1000) AS n WHERE "id" = ${template}`.execute(
          trx
        )
      );
      const spent = await f.payment({
        status: "Posted",
        amount: 11,
        rate: 1.1,
        noApplication: true
      });
      await manySettlements(f, "targetSalesInvoiceId", f.invoiceId, spent);
      const result = await getAvailableOnAccountCreditSources(
        client,
        f.companyId,
        party,
        "EUR"
      );
      expect(result.data?.sources).toHaveLength(1002);
      // 1,001 of 11 EUR, and 11 − 10.01 of the last.
      expect(result.data?.availableDocumentAmount).toBe(11011.99);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "a memo's credit is reserved by other Drafts, not by voided payments or the caller's own, and by its refunds",
  async (client) => {
    const f = await paymentFixture();
    const other = await paymentFixture();
    try {
      const available = (excludePaymentId?: string) =>
        getAvailableCreditsForParty(
          client,
          f.companyId,
          { side: "sales", customerId: f.customerId },
          excludePaymentId,
          "EUR"
        );
      const memoId = await memo(f);
      await memo(other);
      await memo(f, { customerId: await anotherCustomer(f) });
      await memo(f, { currencyCode: "USD" });
      await memo(f, { direction: "Debit" });
      await memo(f, { status: "Draft" });
      await memo(f, { status: "Voided" });
      const staged = async (
        status: "Draft" | "Voided",
        sourceAmount: number,
        appliedAmount: number
      ) => {
        const paymentId = await f.payment({ noApplication: true });
        await setPayment(f, paymentId, { status });
        await settle(f, {
          memoId,
          appliedViaPaymentId: paymentId,
          targetSalesInvoiceId: f.invoiceId,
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
      const refund = await f.payment({ status: "Posted", noApplication: true });
      await setPayment(f, refund, { paymentType: "Disbursement" });
      await settle(f, {
        paymentId: refund,
        targetMemoId: memoId,
        sourceAmount: 22,
        appliedAmount: 20,
        fxGainLossAmount: 2.4
      });
      expect((await available(own)).data).toMatchObject([
        { ...expected, remaining: 20, remainingDocument: 22 }
      ]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

postgrestTest(
  "changing a draft payment to a supplier clears its customer",
  async (client) => {
    const f = await paymentFixture();
    try {
      const id = await f.payment({ noApplication: true });
      const supplierId = await supplier(f);
      const saved = await upsertPayment(client, {
        id,
        updatedBy: "system",
        paymentType: "Receipt",
        supplierId,
        paymentDate: "2026-09-07",
        currencyCode: "EUR",
        exchangeRate: 1,
        totalAmount: 10,
        bankAccount: f.account("bank")
      });
      expect(saved.error).toBeNull();
      expect(
        await f.db
          .selectFrom("payment")
          .select(["customerId", "supplierId"])
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).toEqual({ customerId: null, supplierId });
    } finally {
      await f.cleanup();
    }
  }
);
