// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import { getCutoverOpenItems } from "@carbon/database/accounting-cutover-reads";
import { loadPurchaseInvoiceDocumentIds } from "@carbon/database/deposit-scope";
import { type Db, fixtureDatabase } from "@e2e/helpers/database";
import { createInvoicedCompany } from "@e2e/helpers/payment";
import { localApiKeyClient } from "@e2e/helpers/supabase";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  getAvailableOnAccountCreditSources,
  getDepositDocuments,
  postPaymentTransaction,
  replaceInvoiceSettlements,
  rebuildPaymentJournals
} from "~/modules/invoicing/invoicing.service";

/** An API key of the company whose one grant is View on Invoicing. */
async function invoicingViewKey(
  f: {
    db: Awaited<ReturnType<typeof createInvoicedCompany>>["db"];
    companyId: string;
  },
  name: string,
  rawKey: string
) {
  const key = await f.db
    .insertInto("apiKey")
    .values({
      name,
      companyId: f.companyId,
      createdBy: "system",
      keyHash: createHash("sha256").update(rawKey).digest("hex"),
      scopes: JSON.stringify({})
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("permission")
    .values({
      companyId: f.companyId,
      apiKeyId: key.id,
      module: "Invoicing",
      level: "View",
      createdBy: "system"
    } as never)
    .execute();
}

/**
 * These tests are about amounts, not dates: every payment, refund and void
 * happens on the payments' own date. A payment posts on its payment date,
 * and a void on `today`, so `today` is that date too.
 */
async function sameDayPaymentFixture(db: Db) {
  const f = await createInvoicedCompany(db);
  return { ...f, args: { ...f.args, today: "2026-09-01" } };
}

async function createPrepayment(db: Db) {
  const f = await sameDayPaymentFixture(db);
  const supplier = await f.db
    .insertInto("supplier")
    .values({ name: "Prepayment supplier", companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const interaction = await f.db
    .insertInto("supplierInteraction")
    .values({ supplierId: supplier.id, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();
  const purchaseOrderId = crypto.randomUUID();
  await f.db
    .insertInto("purchaseOrder")
    .values({
      id: purchaseOrderId,
      purchaseOrderId: "PO-PREPAY",
      supplierId: supplier.id,
      supplierInteractionId: interaction.id,
      currencyCode: "EUR",
      exchangeRate: 1.1,
      companyId: f.companyId,
      createdBy: "system",
      status: "To Receive and Invoice"
    })
    .execute();
  const originalAccount = f.account("prepayment");
  const changedAccount = f.account("new-prepayment");
  await f.db
    .insertInto("account")
    .values(
      [originalAccount, changedAccount].map((id) => ({
        id,
        name: id,
        class: "Asset" as const,
        incomeBalance: "Balance Sheet" as const,
        companyGroupId: f.groupId,
        createdBy: "system"
      }))
    )
    .execute();
  await f.db
    .updateTable("accountDefault")
    .set({ supplierPrepaymentAccount: originalAccount })
    .where("companyId", "=", f.companyId)
    .execute();
  const payment = async (amount: number, refund = false, rate = 1.1) => {
    const id = await f.payment({ amount, rate, noApplication: true });
    await f.db
      .updateTable("payment")
      .set({
        customerId: null,
        supplierId: supplier.id,
        purchaseOrderId,
        paymentType: refund ? "Receipt" : "Disbursement"
      })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
    return id;
  };
  const post = (paymentId: string, type: "post" | "void" = "post") =>
    postPaymentTransaction(f.db, { ...f.args, paymentId, type });
  const lines = (journalId: string) =>
    f.db
      .selectFrom("journalLine")
      .select(["accountId", "amount"])
      .where("journalId", "=", journalId)
      .where("companyId", "=", f.companyId)
      .orderBy("accountId")
      .execute();
  return {
    ...f,
    supplierId: supplier.id,
    interactionId: interaction.id,
    purchaseOrderId,
    originalAccount,
    changedAccount,
    payment,
    post,
    lines
  };
}

test("a supplier prepayment refund releases original carrying value and account, rejects excess, and restores principal when voided", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  await prepayment.db
    .updateTable("accountDefault")
    .set({ supplierPrepaymentAccount: prepayment.changedAccount })
    .where("companyId", "=", prepayment.companyId)
    .execute();
  const refund = await prepayment.payment(55, true, 1.25);
  const posted = await prepayment.post(refund);
  expect(await prepayment.lines(posted.journalId!)).toEqual([
    { accountId: prepayment.account("bank"), amount: 44 },
    { accountId: prepayment.account("loss"), amount: 6 },
    { accountId: prepayment.originalAccount, amount: -50 }
  ]);
  const settlement = await prepayment.db
    .selectFrom("invoiceSettlement")
    .select([
      "sourcePaymentId",
      "targetPaymentId",
      "sourceAmount",
      "appliedAmount",
      "fxGainLossAmount"
    ])
    .where("paymentId", "=", refund)
    .where("companyId", "=", prepayment.companyId)
    .executeTakeFirstOrThrow();
  expect(settlement).toEqual({
    sourcePaymentId: source,
    targetPaymentId: source,
    sourceAmount: 55,
    appliedAmount: 50,
    fxGainLossAmount: 0
  });
  const openingItems = await getCutoverOpenItems(prepayment.db, {
    companyId: prepayment.companyId,
    cutoverDate: "2026-09-08"
  });
  expect(
    openingItems
      .filter((item) => item.documentId === source)
      .map((item) => ({ accountId: item.accountId, amount: item.amount }))
  ).toEqual([{ accountId: prepayment.originalAccount, amount: 50 }]);
  expect(openingItems.filter((item) => item.documentId === refund)).toEqual([]);
  const rollback = new Error("restore refund journal");
  await expect(
    fixtureDatabase(prepayment.db)
      .transaction()
      .execute(async (trx) => {
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        await trx
          .deleteFrom("journalLine")
          .where("journalId", "=", posted.journalId!)
          .where("companyId", "=", prepayment.companyId)
          .execute();
        await sql`SET LOCAL session_replication_role = origin`.execute(trx);
        const legacyItems = await getCutoverOpenItems(trx, {
          companyId: prepayment.companyId,
          cutoverDate: "2026-09-08"
        });
        expect(
          legacyItems
            .filter((item) => item.documentId === source)
            .map((item) => ({
              accountId: item.accountId,
              amount: item.amount
            }))
        ).toEqual([{ accountId: prepayment.originalAccount, amount: 50 }]);
        expect(
          legacyItems.filter((item) => item.documentId === refund)
        ).toEqual([]);
        throw rollback;
      })
  ).rejects.toBe(rollback);
  await expect(prepayment.post(source, "void")).rejects.toThrow();
  const excess = await prepayment.payment(55.01, true);
  await expect(prepayment.post(excess)).rejects.toThrow();
  const last = await prepayment.payment(55, true);
  await prepayment.post(last);
  const empty = await prepayment.payment(0.01, true);
  await expect(prepayment.post(empty)).rejects.toThrow();
  await prepayment.post(last, "void");
  await prepayment.post(refund, "void");
  const restored = await prepayment.payment(110, true);
  await prepayment.post(restored);
  await prepayment.post(restored, "void");
  await prepayment.post(source, "void");
});

test("an invoice cannot spend principal already returned by a supplier prepayment refund", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const refund = await prepayment.payment(55, true);
  await prepayment.post(refund);
  const invoiceId = await supplierInvoice(prepayment);
  const pay = await prepayment.payment(0);
  await prepayment.db
    .insertInto("invoiceSettlement")
    .values({
      paymentId: pay,
      targetPurchaseInvoiceId: invoiceId,
      sourcePaymentId: source,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: prepayment.companyId,
      createdBy: "system"
    })
    .execute();
  await expect(prepayment.post(pay)).rejects.toThrow();
  await prepayment.post(refund, "void");
  const postedInvoicePayment = await prepayment.post(pay);
  expect(await prepayment.lines(postedInvoicePayment.journalId!)).toEqual([
    { accountId: prepayment.account("employee-payable"), amount: -100 },
    { accountId: prepayment.originalAccount, amount: -100 }
  ]);
  expect(
    await prepayment.db
      .selectFrom("invoiceSettlement")
      .select(["sourcePaymentId", "sourceAmount", "appliedAmount"])
      .where("paymentId", "=", pay)
      .where("companyId", "=", prepayment.companyId)
      .execute()
  ).toEqual([
    { sourcePaymentId: source, sourceAmount: 110, appliedAmount: 100 }
  ]);
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Voided" })
        .where("id", "=", source)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/posted payments consume/i);
  await prepayment.post(pay, "void");
  await prepayment.post(source, "void");
});

test("a fully refunded prepayment rebuilds from its original deposit account after cutover supersedes its journal", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  const original = await prepayment.post(source);
  const refund = await prepayment.payment(110, true, 1.25);
  const posted = await prepayment.post(refund);
  const expected = await prepayment.lines(posted.journalId!);
  await prepayment.db
    .updateTable("accountDefault")
    .set({ supplierPrepaymentAccount: prepayment.changedAccount })
    .where("companyId", "=", prepayment.companyId)
    .execute();
  await fixtureDatabase(prepayment.db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .updateTable("journal")
        .set({ status: "Superseded" })
        .where("id", "in", [original.journalId!, posted.journalId!])
        .where("companyId", "=", prepayment.companyId)
        .execute();
      await sql`SET LOCAL session_replication_role = origin`.execute(trx);
      const payment = await trx
        .selectFrom("payment")
        .selectAll()
        .where("id", "=", refund)
        .where("companyId", "=", prepayment.companyId)
        .executeTakeFirstOrThrow();
      const [rebuilt] = await rebuildPaymentJournals(
        trx,
        [payment],
        prepayment.companyId,
        { postingStatus: "Posted", feeByPaymentId: new Map() }
      );
      expect(
        rebuilt!.lines
          .map(({ accountId, amount }) => ({ accountId, amount }))
          .sort((a, b) => a.accountId.localeCompare(b.accountId))
      ).toEqual(expected);
    });
});

type PrepaymentFixture = Awaited<ReturnType<typeof createPrepayment>>;

async function supplierInvoice(f: PrepaymentFixture) {
  const invoiceId = crypto.randomUUID();
  await f.db
    .insertInto("purchaseInvoice")
    .values({
      id: invoiceId,
      invoiceId,
      supplierId: f.supplierId,
      supplierInteractionId: f.interactionId,
      currencyCode: "EUR",
      exchangeRate: 1.1,
      status: "Open",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  const orderLine = await f.db
    .insertInto("purchaseOrderLine")
    .values({
      purchaseOrderId: f.purchaseOrderId,
      purchaseOrderLineType: "G/L Account",
      accountId: f.account("loss"),
      companyId: f.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("purchaseInvoiceLine")
    .values({
      invoiceId,
      invoiceLineType: "G/L Account",
      quantity: 1,
      supplierUnitPrice: 110,
      exchangeRate: 1.1,
      accountId: f.account("loss"),
      purchaseOrderLineId: orderLine.id,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  expect(
    await loadPurchaseInvoiceDocumentIds(f.db, f.companyId, [invoiceId])
  ).toEqual(new Map([[invoiceId, { purchaseOrderIds: [f.purchaseOrderId] }]]));
  const period = await f.db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const journal = await f.db
    .insertInto("journal")
    .values({
      journalEntryId: invoiceId,
      accountingPeriodId: period.id,
      companyId: f.companyId,
      sourceType: "Purchase Invoice",
      status: "Posted",
      postingDate: "2026-09-07",
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("journalLine")
    .values(
      [
        {
          accountId: f.account("employee-payable"),
          description: "Accounts Payable"
        },
        { accountId: f.account("loss"), description: "Invoice offset" }
      ].map((line) => ({
        ...line,
        amount: 100,
        quantity: 1,
        journalId: journal.id,
        documentId: invoiceId,
        documentType: "Invoice" as const,
        journalLineReference: invoiceId,
        companyId: f.companyId
      }))
    )
    .execute();
  return invoiceId;
}

async function refundApplication(
  f: PrepaymentFixture,
  paymentId: string,
  sourceId: string,
  overrides = {}
) {
  return f.db
    .insertInto("invoiceSettlement")
    .values({
      paymentId,
      targetPaymentId: sourceId,
      sourcePaymentId: sourceId,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: f.companyId,
      createdBy: "system",
      ...overrides
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

async function guarded<T>(
  f: Pick<PrepaymentFixture, "db">,
  run: (db: typeof f.db) => Promise<T>
) {
  return f.db.transaction().execute(async (db) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(db);
    return run(db);
  });
}

test("saved prepayments refuse a changed supplier atomically and can be retried", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const paymentId = await prepayment.payment(110);
  const replacement = await prepayment.db
    .insertInto("supplier")
    .values({
      name: "Replacement supplier",
      readableId: "SUP-REPLACEMENT",
      companyId: prepayment.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await prepayment.db
    .updateTable("purchaseOrder")
    .set({ supplierId: replacement.id })
    .where("id", "=", prepayment.purchaseOrderId)
    .where("companyId", "=", prepayment.companyId)
    .execute();
  await expect(prepayment.post(paymentId)).rejects.toThrow(/supplier/i);
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", paymentId)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
  expect(
    await prepayment.db
      .selectFrom("invoiceSettlement")
      .select("id")
      .where("paymentId", "=", paymentId)
      .where("companyId", "=", prepayment.companyId)
      .execute()
  ).toEqual([]);
  await prepayment.db
    .updateTable("purchaseOrder")
    .set({ supplierId: prepayment.supplierId })
    .where("id", "=", prepayment.purchaseOrderId)
    .where("companyId", "=", prepayment.companyId)
    .execute();
  await prepayment.post(paymentId);
});

test("independent simultaneous refunds cannot return the same advance twice", async ({
  connect,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const left = await connect();
  const right = await connect();
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const refunds = await Promise.all([
    prepayment.payment(110, true),
    prepayment.payment(110, true)
  ]);
  const results = await Promise.allSettled([
    postPaymentTransaction(left, {
      ...prepayment.args,
      paymentId: refunds[0]!
    }),
    postPaymentTransaction(right, {
      ...prepayment.args,
      paymentId: refunds[1]!
    })
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1);
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status !== "rejected")
    throw new Error("Expected exhausted advance refusal");
  expect(String(failed.reason)).toMatch(/refund|remaining|exceed/i);
  const states = await prepayment.db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "in", refunds)
    .where("companyId", "=", prepayment.companyId)
    .execute();
  expect(
    states.filter((row) => row.status === "Draft" && row.journalId === null)
  ).toHaveLength(1);
  expect(
    states.filter((row) => row.status === "Posted" && row.journalId !== null)
  ).toHaveLength(1);
  expect(
    await prepayment.db
      .selectFrom("invoiceSettlement")
      .select(["sourceAmount", "appliedAmount"])
      .where("companyId", "=", prepayment.companyId)
      .where("targetPaymentId", "=", source)
      .execute()
  ).toEqual([{ sourceAmount: 110, appliedAmount: 100 }]);
  const winner = results.findIndex((result) => result.status === "fulfilled");
  await prepayment.post(refunds[winner]!, "void");
  await prepayment.post(refunds[1 - winner]!);
});

test("posted purchase order advances keep their company, supplier and order scope", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const other = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  await expect(
    prepayment.db
      .updateTable("payment")
      .set({ purchaseOrderId: other.purchaseOrderId })
      .where("id", "=", source)
      .where("companyId", "=", prepayment.companyId)
      .execute()
  ).rejects.toThrow();
  await expect(
    guarded(prepayment, (db) =>
      db
        .deleteFrom("purchaseOrder")
        .where("id", "=", prepayment.purchaseOrderId)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/posted prepayments/i);
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("purchaseOrder")
        .set({ supplierId: other.supplierId })
        .where("id", "=", prepayment.purchaseOrderId)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/posted prepayments/i);
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Draft" })
        .where("id", "=", source)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow();
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["purchaseOrderId", "status"])
      .where("id", "=", source)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ purchaseOrderId: prepayment.purchaseOrderId, status: "Posted" });
});

test("direct refunds must match their original advance and fully allocate before posting", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const refund = await prepayment.payment(110, true);
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", refund)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/allocate/i);
  const row = await refundApplication(prepayment, refund, source);
  for (const patch of [
    { currencyCode: "USD" },
    { purchaseOrderId: null },
    {
      supplierId: null,
      customerId: prepayment.customerId,
      paymentType: "Disbursement" as const
    }
  ]) {
    await expect(
      guarded(prepayment, (db) =>
        db
          .updateTable("payment")
          .set({ ...patch, status: "Posted" })
          .where("id", "=", refund)
          .where("companyId", "=", prepayment.companyId)
          .execute()
      )
    ).rejects.toThrow();
  }
  for (const patch of [
    { sourceAmount: 110.001 },
    { appliedAmount: 101 },
    { appliedAmount: 99 }
  ]) {
    await expect(
      guarded(prepayment, async (db) => {
        await db
          .updateTable("invoiceSettlement")
          .set(patch)
          .where("id", "=", row.id)
          .where("companyId", "=", prepayment.companyId)
          .execute();
        await db
          .updateTable("payment")
          .set({ status: "Posted" })
          .where("id", "=", refund)
          .where("companyId", "=", prepayment.companyId)
          .execute();
      })
    ).rejects.toThrow();
  }
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", refund)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
});

test("directly posted refunds serialize on their advance and cannot consume it twice", async ({
  connect,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const left = await connect();
  const right = await connect();
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const refunds = await Promise.all([
    prepayment.payment(110, true),
    prepayment.payment(110, true)
  ]);
  await refundApplication(prepayment, refunds[0]!, source);
  await refundApplication(prepayment, refunds[1]!, source);
  const post = (db: typeof left, id: string) =>
    db.transaction().execute(async (trx) => {
      await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(trx);
      return trx
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", id)
        .where("companyId", "=", prepayment.companyId)
        .execute();
    });
  const results = await Promise.allSettled([
    post(left, refunds[0]!),
    post(right, refunds[1]!)
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1
  );
  const winner = results.findIndex((result) => result.status === "fulfilled");
  await expect(
    guarded(prepayment, (db) =>
      db
        .deleteFrom("invoiceSettlement")
        .where("paymentId", "=", refunds[winner]!)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/cannot be changed/i);
  await expect(
    guarded(prepayment, (db) =>
      db
        .insertInto("invoiceSettlement")
        .values({
          paymentId: refunds[winner]!,
          targetPaymentId: source,
          sourcePaymentId: source,
          sourceAmount: 1,
          appliedAmount: 0.90909,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.1,
          companyId: prepayment.companyId,
          appliedDate: "2026-09-07",
          createdBy: "system"
        })
        .execute()
    )
  ).rejects.toThrow(/cannot be changed/i);
});

test("an ineffective draft refund does not prevent its source from being voided", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const refund = await prepayment.payment(110, true);
  await refundApplication(prepayment, refund, source);
  await guarded(prepayment, (db) =>
    db
      .updateTable("payment")
      .set({ status: "Voided" })
      .where("id", "=", source)
      .where("companyId", "=", prepayment.companyId)
      .execute()
  );
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", refund)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow();
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", refund)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
});

test("a refund and an invoice posting cannot spend the same supplier advance concurrently", async ({
  connect,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const left = await connect();
  const right = await connect();
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const invoiceId = await supplierInvoice(prepayment);
  const invoicePayment = await prepayment.payment(0);
  await prepayment.db
    .insertInto("invoiceSettlement")
    .values({
      paymentId: invoicePayment,
      targetPurchaseInvoiceId: invoiceId,
      sourcePaymentId: source,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: prepayment.companyId,
      createdBy: "system"
    })
    .execute();
  const refund = await prepayment.payment(110, true);
  const payments = [invoicePayment, refund];
  const results = await Promise.allSettled([
    postPaymentTransaction(left, {
      ...prepayment.args,
      paymentId: invoicePayment
    }),
    postPaymentTransaction(right, { ...prepayment.args, paymentId: refund })
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1);
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status !== "rejected")
    throw new Error("Expected exhausted advance refusal");
  expect(String(failed.reason)).toMatch(/fund|exceed|remaining/i);
  const winner = results.findIndex((result) => result.status === "fulfilled");
  const loser = 1 - winner;
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", payments[loser]!)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", journalId: null });
  expect(
    await prepayment.db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", prepayment.companyId)
      .where("sourceType", "=", "Payment")
      .execute()
  ).toHaveLength(2);
  await prepayment.post(payments[winner]!, "void");
  const retried = await prepayment.post(payments[loser]!);
  expect(retried.journalId).not.toBeNull();
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select("status")
      .where("id", "=", payments[loser]!)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Posted" });
  await prepayment.post(payments[loser]!, "void");
  await prepayment.post(source, "void");
});

test("draft applications cannot be reparented into posted refunds", async ({
  db
}) => {
  const prepayment = await createPrepayment(db);
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const postedRefund = await prepayment.payment(55, true);
  await prepayment.post(postedRefund);
  const draft = await prepayment.payment(55, true);
  const application = await refundApplication(prepayment, draft, source, {
    sourceAmount: 55,
    appliedAmount: 50
  });
  await expect(
    guarded(prepayment, (db) =>
      db
        .updateTable("invoiceSettlement")
        .set({ paymentId: postedRefund })
        .where("id", "=", application.id)
        .where("companyId", "=", prepayment.companyId)
        .execute()
    )
  ).rejects.toThrow(/cannot be changed/i);
  expect(
    await prepayment.db
      .selectFrom("invoiceSettlement")
      .select("paymentId")
      .where("id", "=", application.id)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ paymentId: draft });
});

test("voiding a funded payment does not acquire its prior advance lock late", async ({
  connect,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const left = await connect();
  const right = await connect();
  const source = await prepayment.payment(110);
  await prepayment.post(source);
  const invoiceId = await supplierInvoice(prepayment);
  const funded = await prepayment.payment(0);
  await prepayment.db
    .insertInto("invoiceSettlement")
    .values({
      paymentId: funded,
      targetPurchaseInvoiceId: invoiceId,
      sourcePaymentId: source,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: prepayment.companyId,
      createdBy: "system"
    })
    .execute();
  await prepayment.post(funded);
  await sql`SET lock_timeout='500ms'`.execute(right);
  await left.transaction().execute(async (trx) => {
    await trx
      .selectFrom("payment")
      .select("id")
      .where("id", "=", source)
      .where("companyId", "=", prepayment.companyId)
      .forUpdate()
      .execute();
    await postPaymentTransaction(right, {
      ...prepayment.args,
      paymentId: funded,
      type: "void"
    });
  });
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select("status")
      .where("id", "=", funded)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Voided" });
  await prepayment.post(source, "void");
});

test("deleting an order with a busy draft payment refuses promptly and can be retried", async ({
  connect,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const left = await connect();
  const right = await connect();
  const draft = await prepayment.payment(110);
  await sql`SET lock_timeout='500ms'`.execute(right);
  await left.transaction().execute(async (trx) => {
    await trx
      .selectFrom("payment")
      .select("id")
      .where("id", "=", draft)
      .where("companyId", "=", prepayment.companyId)
      .forUpdate()
      .execute();
    await expect(
      right.transaction().execute(async (tx) => {
        await sql`SET LOCAL "app.sync_in_progress"='false'`.execute(tx);
        await tx
          .deleteFrom("purchaseOrder")
          .where("id", "=", prepayment.purchaseOrderId)
          .where("companyId", "=", prepayment.companyId)
          .execute();
      })
    ).rejects.toThrow(/could not obtain lock/i);
  });
  await guarded(prepayment, (db) =>
    db
      .deleteFrom("purchaseOrder")
      .where("id", "=", prepayment.purchaseOrderId)
      .where("companyId", "=", prepayment.companyId)
      .execute()
  );
  expect(
    await prepayment.db
      .selectFrom("payment")
      .select(["status", "purchaseOrderId"])
      .where("id", "=", draft)
      .where("companyId", "=", prepayment.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Draft", purchaseOrderId: null });
});

async function createCustomerDeposit(db: Db) {
  const f = await sameDayPaymentFixture(db);
  const order = await f.db
    .insertInto("salesOrder")
    .values({
      salesOrderId: "SO-LEGACY-REFUND",
      customerId: f.customerId,
      companyId: f.companyId,
      createdBy: "system",
      currencyCode: "EUR",
      exchangeRate: 1.1
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const depositAccount = f.account("customer-deposit");
  await f.db
    .insertInto("account")
    .values({
      id: depositAccount,
      name: "Customer deposits",
      class: "Liability",
      incomeBalance: "Balance Sheet",
      companyGroupId: f.groupId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("accountDefault")
    .set({ prepaymentAccount: depositAccount })
    .where("companyId", "=", f.companyId)
    .execute();
  const payment = async (amount: number, refund = false, rate = 1.1) => {
    const id = await f.payment({ amount, rate, noApplication: true });
    await f.db
      .updateTable("payment")
      .set({
        salesOrderId: order.id,
        paymentType: refund ? "Disbursement" : "Receipt"
      })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
    return id;
  };
  const post = (paymentId: string, type: "post" | "void" = "post") =>
    postPaymentTransaction(f.db, { ...f.args, paymentId, type });
  const historicalRefund = async (amount: number, rate = 1.1) => {
    const id = await payment(amount, true, rate);
    await fixtureDatabase(f.db)
      .transaction()
      .execute(async (trx) => {
        // Before advance-consumption applications existed, posting wrote only these journal lines.
        await sql`SET LOCAL session_replication_role = replica`.execute(trx);
        const journal = await trx
          .insertInto("journal")
          .values({
            journalEntryId: id,
            companyId: f.companyId,
            sourceType: "Payment",
            status: "Posted",
            postingDate: "2026-09-07",
            createdBy: "system"
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("journalLine")
          .values(
            [
              {
                accountId: f.account("bank"),
                amount: -toBaseAmount(amount, rate),
                description: "Bank / Cash"
              },
              {
                accountId: depositAccount,
                amount: -toBaseAmount(amount, rate),
                description: "Customer Deposit"
              }
            ].map((line) => ({
              ...line,
              journalId: journal.id,
              companyId: f.companyId,
              documentType: "Payment" as const,
              documentId: id,
              quantity: 1,
              journalLineReference: id
            }))
          )
          .execute();
        await trx
          .updateTable("payment")
          .set({
            status: "Posted",
            journalId: journal.id,
            postingDate: "2026-09-07"
          })
          .where("id", "=", id)
          .where("companyId", "=", f.companyId)
          .execute();
      });
    return id;
  };
  return {
    ...f,
    orderId: order.id,
    depositAccount,
    payment,
    post,
    historicalRefund
  };
}

test("historical customer refunds reserve their original advance before another refund posts", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  await customerDeposit.historicalRefund(44);
  const excess = await customerDeposit.payment(66.01, true);
  await expect(customerDeposit.post(excess)).rejects.toThrow(
    /remaining|historical/i
  );
  const remainder = await customerDeposit.payment(66, true);
  await customerDeposit.post(remainder);
  const empty = await customerDeposit.payment(0.01, true);
  await expect(customerDeposit.post(empty)).rejects.toThrow(
    /remaining|historical/i
  );
});

test("the refund picker excludes prepayments fully spent by their own cash applications", async ({
  client,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const invoiceId = await supplierInvoice(prepayment);
  const payment = await prepayment.payment(110);
  await prepayment.db
    .insertInto("invoiceSettlement")
    .values({
      paymentId: payment,
      targetPurchaseInvoiceId: invoiceId,
      sourceAmount: 110,
      appliedAmount: 100,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      companyId: prepayment.companyId,
      createdBy: "system",
      appliedDate: "2026-09-07"
    })
    .execute();
  await prepayment.post(payment);
  const docs = await getDepositDocuments(client, prepayment.companyId);
  expect(
    docs.find((doc) => doc.id === prepayment.purchaseOrderId)
      ?.refundableCurrencyCodes
  ).toEqual([]);
});

test("historically refunded advances cannot be voided until the historical refund is voided", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  const legacy = await customerDeposit.historicalRefund(44);
  await expect(
    guarded(customerDeposit, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Voided" })
        .where("id", "=", advance)
        .where("companyId", "=", customerDeposit.companyId)
        .execute()
    )
  ).rejects.toThrow(/historical|refund/i);
  await expect(customerDeposit.post(advance, "void")).rejects.toThrow(
    /historical|refund/i
  );
  await customerDeposit.post(legacy, "void");
  await customerDeposit.post(advance, "void");
});

test("direct refund posting cannot spend cash already returned by a historical refund", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  await customerDeposit.historicalRefund(44);
  const refund = await customerDeposit.payment(110, true);
  await guarded(customerDeposit, (db) =>
    db
      .insertInto("invoiceSettlement")
      .values({
        paymentId: refund,
        targetPaymentId: advance,
        sourcePaymentId: advance,
        sourceAmount: 110,
        appliedAmount: 100,
        sourceExchangeRate: 1.1,
        targetExchangeRate: 1.1,
        appliedDate: "2026-09-07",
        companyId: customerDeposit.companyId,
        createdBy: "system"
      })
      .execute()
  );
  await expect(
    guarded(customerDeposit, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", refund)
        .where("companyId", "=", customerDeposit.companyId)
        .execute()
    )
  ).rejects.toThrow(/historical|remaining/i);
});

test("fully refunded historical deposits have no remaining funding and cutover keeps their net journal balance", async ({
  client,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  await customerDeposit.historicalRefund(110);
  const available = await getAvailableOnAccountCreditSources(
    client,
    customerDeposit.companyId,
    { paymentType: "Receipt", customerId: customerDeposit.customerId },
    "EUR"
  );
  expect(available.error).toBeNull();
  expect(available.data?.sources).toEqual([]);
  await expect(
    customerDeposit.post(await customerDeposit.payment(0.01, true))
  ).rejects.toThrow(/remaining|historical/i);
  const items = await getCutoverOpenItems(customerDeposit.db, {
    companyId: customerDeposit.companyId,
    cutoverDate: "2026-09-08"
  });
  expect(
    items
      .filter((item) => item.accountId === customerDeposit.depositAccount)
      .reduce((sum, item) => sum + item.amount, 0)
  ).toBe(0);
});

test("multiple historical advances coexist with modern refunds and voids", async ({
  client,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  await customerDeposit.post(await customerDeposit.payment(55));
  await customerDeposit.post(await customerDeposit.payment(110));
  const legacy = await customerDeposit.historicalRefund(132);
  const modern = await customerDeposit.payment(33, true);
  await customerDeposit.post(modern);
  const available = () =>
    getAvailableOnAccountCreditSources(
      client,
      customerDeposit.companyId,
      { paymentType: "Receipt", customerId: customerDeposit.customerId },
      "EUR"
    );
  expect((await available()).data?.sources).toEqual([]);
  await customerDeposit.post(modern, "void");
  expect(
    (await available()).data?.sources.reduce(
      (sum, source) => sum + source.remainingDocument,
      0
    )
  ).toBe(33);
  await customerDeposit.post(legacy, "void");
  expect(
    (await available()).data?.sources.reduce(
      (sum, source) => sum + source.remainingDocument,
      0
    )
  ).toBe(165);
  await customerDeposit.post(await customerDeposit.payment(165, true));
});

test("incompatible historical carrying values require reconciliation without changing their journal", async ({
  client,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  await customerDeposit.post(await customerDeposit.payment(110));
  const legacy = await customerDeposit.historicalRefund(44, 1.25);
  const before = await customerDeposit.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("documentId", "=", legacy)
    .where("companyId", "=", customerDeposit.companyId)
    .orderBy("accountId")
    .execute();
  await expect(
    customerDeposit.post(await customerDeposit.payment(66, true))
  ).rejects.toThrow(/Reconcile historical deposit refund/);
  expect(
    (
      await getAvailableOnAccountCreditSources(
        client,
        customerDeposit.companyId,
        { paymentType: "Receipt", customerId: customerDeposit.customerId },
        "EUR"
      )
    ).error?.message
  ).toMatch(/Reconcile historical deposit refund/);
  expect(
    await customerDeposit.db
      .selectFrom("journalLine")
      .select(["accountId", "amount"])
      .where("documentId", "=", legacy)
      .where("companyId", "=", customerDeposit.companyId)
      .orderBy("accountId")
      .execute()
  ).toEqual(before);
  const items = await getCutoverOpenItems(customerDeposit.db, {
    companyId: customerDeposit.companyId,
    cutoverDate: "2026-09-08"
  });
  expect(
    items
      .filter((item) => item.accountId === customerDeposit.depositAccount)
      .reduce((sum, item) => sum + item.amount, 0)
  ).toBeCloseTo(64.8, 6);
});

test("invoice application editing and posting cannot reuse historically refunded principal", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  await customerDeposit.historicalRefund(44);
  await customerDeposit.db
    .updateTable("salesInvoiceLine")
    .set({ salesOrderId: customerDeposit.orderId })
    .where("invoiceId", "=", customerDeposit.invoiceId)
    .where("companyId", "=", customerDeposit.companyId)
    .execute();
  const paymentId = await customerDeposit.payment(0);
  const application = {
    targetSalesInvoiceId: customerDeposit.invoiceId,
    appliedAmount: 100,
    discountAmount: 0,
    writeOffAmount: 0,
    sourceAmount: 110,
    sourcePaymentId: advance,
    sourceExchangeRate: 1.1,
    targetExchangeRate: 1.1,
    appliedDate: "2026-09-07"
  };
  const { sourcePaymentId: _source, ...request } = application;
  await expect(
    replaceInvoiceSettlements(customerDeposit.db, {
      paymentId,
      companyId: customerDeposit.companyId,
      createdBy: "system",
      applications: [request]
    })
  ).rejects.toThrow(/remaining|funding|cash|principal|historical/i);
  await customerDeposit.db
    .insertInto("invoiceSettlement")
    .values({
      ...application,
      paymentId,
      companyId: customerDeposit.companyId,
      createdBy: "system"
    })
    .execute();
  await expect(customerDeposit.post(paymentId)).rejects.toThrow();
  await customerDeposit.db
    .deleteFrom("invoiceSettlement")
    .where("paymentId", "=", paymentId)
    .where("companyId", "=", customerDeposit.companyId)
    .execute();
  await replaceInvoiceSettlements(customerDeposit.db, {
    paymentId,
    companyId: customerDeposit.companyId,
    createdBy: "system",
    applications: [{ ...request, sourceAmount: 66, appliedAmount: 60 }]
  });
  await customerDeposit.post(paymentId);
});

test("direct historical refund guards preserve each original deposit account", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const a = await customerDeposit.payment(110);
  await customerDeposit.post(a);
  await customerDeposit.db
    .insertInto("account")
    .values({
      id: customerDeposit.account("second-deposit"),
      name: "Second deposits",
      class: "Liability",
      incomeBalance: "Balance Sheet",
      companyGroupId: customerDeposit.groupId,
      createdBy: "system"
    })
    .execute();
  await customerDeposit.db
    .updateTable("accountDefault")
    .set({ prepaymentAccount: customerDeposit.account("second-deposit") })
    .where("companyId", "=", customerDeposit.companyId)
    .execute();
  await customerDeposit.post(await customerDeposit.payment(110));
  await customerDeposit.historicalRefund(110);
  const refund = await customerDeposit.payment(110, true);
  await guarded(customerDeposit, (db) =>
    db
      .insertInto("invoiceSettlement")
      .values({
        paymentId: refund,
        targetPaymentId: a,
        sourcePaymentId: a,
        sourceAmount: 110,
        appliedAmount: 100,
        sourceExchangeRate: 1.1,
        targetExchangeRate: 1.1,
        appliedDate: "2026-09-07",
        companyId: customerDeposit.companyId,
        createdBy: "system"
      })
      .execute()
  );
  await expect(
    guarded(customerDeposit, (db) =>
      db
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", refund)
        .where("companyId", "=", customerDeposit.companyId)
        .execute()
    )
  ).rejects.toThrow(/historical|remaining|reconcile/i);
});

test("direct historical refund guards reject ambiguous mixed-rate source reuse", async ({
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const a = await customerDeposit.payment(100, false, 1);
  await customerDeposit.post(a);
  await customerDeposit.post(await customerDeposit.payment(100, false, 2));
  await customerDeposit.historicalRefund(100, 1);
  const refund = await customerDeposit.payment(50, true, 1);
  await expect(
    guarded(customerDeposit, async (db) => {
      await db
        .insertInto("invoiceSettlement")
        .values({
          paymentId: refund,
          targetPaymentId: a,
          sourcePaymentId: a,
          sourceAmount: 50,
          appliedAmount: 50,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: "2026-09-07",
          companyId: customerDeposit.companyId,
          createdBy: "system"
        })
        .execute();
      await db
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("id", "=", refund)
        .where("companyId", "=", customerDeposit.companyId)
        .execute();
    })
  ).rejects.toThrow(/historical|remaining|reconcile/i);
});

test("invoicing-only callers can calculate historical funding without journal access", async ({
  client: trusted,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  await customerDeposit.historicalRefund(44);
  const rawKey = `crbn_review_${crypto.randomUUID()}`;
  await invoicingViewKey(customerDeposit, "Invoicing only", rawKey);
  const caller = localApiKeyClient(rawKey);
  expect(caller).not.toBeNull();
  const visible = await caller
    .from("payment")
    .select("id")
    .eq("companyId", customerDeposit.companyId)
    .eq("id", advance);
  expect(visible.error).toBeNull();
  expect(visible.data).toHaveLength(1);
  const hidden = await caller
    .from("journalLine")
    .select("id")
    .eq("companyId", customerDeposit.companyId);
  expect(hidden.error).toBeNull();
  expect(hidden.data).toEqual([]);
  const available = await getAvailableOnAccountCreditSources(
    caller,
    customerDeposit.companyId,
    { paymentType: "Receipt", customerId: customerDeposit.customerId },
    "EUR",
    trusted
  );
  expect(available.error).toBeNull();
  expect(
    available.data?.sources.map((source) => ({
      amount: source.remainingDocument,
      base: source.remainingBase
    }))
  ).toEqual([{ amount: 66, base: 60 }]);
});

test("voiding a historical refund does not lock a sibling draft deposit", async ({
  connect,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const second = await connect();
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  const legacy = await customerDeposit.historicalRefund(44);
  const draft = await customerDeposit.payment(55);
  let ready = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrived = async () => {
    if (++ready === 2) release();
    await barrier;
  };
  const results = await Promise.allSettled([
    customerDeposit.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(trx);
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      await trx
        .selectFrom("payment")
        .select("id")
        .where("companyId", "=", customerDeposit.companyId)
        .where("id", "in", [advance, legacy])
        .orderBy("id")
        .forUpdate()
        .execute();
      await arrived();
      await trx
        .updateTable("payment")
        .set({ status: "Voided" })
        .where("companyId", "=", customerDeposit.companyId)
        .where("id", "=", legacy)
        .execute();
    }),
    second.transaction().execute(async (trx) => {
      await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(trx);
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      await trx
        .selectFrom("payment")
        .select("id")
        .where("companyId", "=", customerDeposit.companyId)
        .where("id", "=", draft)
        .forUpdate()
        .execute();
      await arrived();
      await trx
        .updateTable("payment")
        .set({ status: "Posted" })
        .where("companyId", "=", customerDeposit.companyId)
        .where("id", "=", draft)
        .execute();
    })
  ]);
  expect(results.map((result) => result.status)).toEqual([
    "fulfilled",
    "fulfilled"
  ]);
});

test("a historical refund fully used for a memo does not reserve a deposit", async ({
  client,
  db
}) => {
  const customerDeposit = await createCustomerDeposit(db);
  const advance = await customerDeposit.payment(110);
  await customerDeposit.post(advance);
  const refund = await customerDeposit.historicalRefund(44);
  await fixtureDatabase(customerDeposit.db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      const memo = await trx
        .insertInto("memo")
        .values({
          memoId: crypto.randomUUID(),
          companyId: customerDeposit.companyId,
          customerId: customerDeposit.customerId,
          direction: "Credit",
          memoDate: "2026-09-07",
          currencyCode: "EUR",
          exchangeRate: 1.1,
          amount: 44,
          status: "Posted",
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .updateTable("journalLine")
        .set({
          accountId: customerDeposit.account("control"),
          amount: 40,
          description: "Accounts Receivable"
        })
        .where("companyId", "=", customerDeposit.companyId)
        .where("documentId", "=", refund)
        .where("description", "=", "Customer Deposit")
        .execute();
      await trx
        .insertInto("invoiceSettlement")
        .values({
          paymentId: refund,
          targetMemoId: memo.id,
          sourceAmount: 44,
          appliedAmount: 40,
          sourceExchangeRate: 1.1,
          targetExchangeRate: 1.1,
          appliedDate: "2026-09-07",
          companyId: customerDeposit.companyId,
          createdBy: "system"
        })
        .execute();
    });
  const available = await getAvailableOnAccountCreditSources(
    client,
    customerDeposit.companyId,
    { paymentType: "Receipt", customerId: customerDeposit.customerId },
    "EUR"
  );
  expect(available.error).toBeNull();
  expect(available.data?.sources[0]?.remainingDocument).toBe(110);
  const rollback = new Error("restore source after raw guard proof");
  await expect(
    customerDeposit.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL "app.sync_in_progress" = 'false'`.execute(trx);
      await trx
        .updateTable("payment")
        .set({ status: "Voided" })
        .where("companyId", "=", customerDeposit.companyId)
        .where("id", "=", advance)
        .execute();
      throw rollback;
    })
  ).rejects.toBe(rollback);
  await customerDeposit.post(advance, "void");
});

test("supplier refund choices aggregate currencies for closed orders and respect caller scope", async ({
  client,
  db
}) => {
  const prepayment = await createPrepayment(db);
  const other = await createPrepayment(db);
  await prepayment.post(await prepayment.payment(110));
  const usd = await prepayment.payment(50, false, 1);
  await prepayment.db
    .updateTable("payment")
    .set({ currencyCode: "USD" })
    .where("companyId", "=", prepayment.companyId)
    .where("id", "=", usd)
    .execute();
  await prepayment.post(usd);
  await other.post(await other.payment(110));
  await prepayment.db
    .updateTable("purchaseOrder")
    .set({ status: "Completed" })
    .where("companyId", "=", prepayment.companyId)
    .where("id", "=", prepayment.purchaseOrderId)
    .execute();
  const currencies = async () => {
    const docs = await getDepositDocuments(client, prepayment.companyId);
    const order = docs.find((doc) => doc.id === prepayment.purchaseOrderId);
    expect(order?.open).toBe(false);
    return order?.refundableCurrencyCodes;
  };
  expect(await currencies()).toEqual(["EUR", "USD"]);
  const refund = await prepayment.payment(110, true);
  await prepayment.post(refund);
  expect(await currencies()).toEqual(["USD"]);
  await prepayment.post(refund, "void");
  expect(await currencies()).toEqual(["EUR", "USD"]);
  const rawKey = `crbn_refund_currencies_${crypto.randomUUID()}`;
  await invoicingViewKey(prepayment, "Refund currency test", rawKey);
  const caller = localApiKeyClient(rawKey);
  const own = await caller.rpc("get_supplier_prepayment_refund_currencies", {
    _company_id: prepayment.companyId
  });
  expect(own.error).toBeNull();
  expect(own.data).toEqual([
    {
      purchaseOrderId: prepayment.purchaseOrderId,
      refundableCurrencyCodes: ["EUR", "USD"]
    }
  ]);
  const foreign = await caller.rpc(
    "get_supplier_prepayment_refund_currencies",
    { _company_id: other.companyId }
  );
  expect(foreign.error).toBeNull();
  expect(foreign.data).toEqual([]);
});
