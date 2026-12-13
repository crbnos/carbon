// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import {
  type Company,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import {
  type Connect,
  connectWithoutTriggers,
  withoutTriggers
} from "@tests/helpers/database";
import {
  draftReceiptFromPurchaseOrder,
  draftSuppliesInvoice,
  receiveFromPurchaseOrder
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  changePurchaseInvoicePostingDate,
  checkPurchaseInvoicePostingDate,
  postPurchaseInvoice,
  voidPurchaseInvoice
} from "~/modules/invoicing/invoicing.server";
import {
  changeInvoiceLineAccount,
  postPayment
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

const issued = "2026-11-30";
const finance = {
  "invoicing.purchaseInvoices": "all",
  "accounting.journalEntries": ["update"]
} as const;

/** A draft for one expense line, issued in the company's November period. */
async function draftExpenseInvoice(
  company: Company,
  dateIssued: string | null = issued
) {
  const periodId = await stampCutover({
    ...company,
    cutoverDate: "2026-11-01",
    periodEnd: issued,
    fiscalYear: 2026,
    periodNumber: 11
  });
  const invoiceId = await draftSuppliesInvoice(
    company,
    dateIssued ? { dateIssued } : {}
  );
  return { invoiceId, periodId };
}

/** Turns the invoice's line into one that receives a part into stock. */
const receiveStock = (company: Company, invoiceId: string) =>
  seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        accountId: null,
        locationId: company.locationId,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1
      })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

/** The invoice header and what its post wrote. */
async function posted(company: Company, invoiceId: string) {
  const { db, companyId } = company;
  const invoice = await db
    .selectFrom("purchaseInvoice")
    .select([
      "status",
      sql<string | null>`"postingDate"::text`.as("postingDate"),
      sql<string | null>`"dateIssued"::text`.as("dateIssued")
    ])
    .where("companyId", "=", companyId)
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  const journals = await db
    .selectFrom("journal")
    .select([
      "accountingPeriodId",
      sql<string>`"postingDate"::text`.as("postingDate")
    ])
    .where("companyId", "=", companyId)
    .where("sourceType", "=", "Purchase Invoice")
    .execute();
  return { invoice, journals };
}

test("an expense invoice posts on the day the supplier issued it, in that day's period", async ({
  company,
  as
}) => {
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  expect(unwrap(await checkPurchaseInvoicePostingDate(caller, input))).toEqual({
    postingDate: issued
  });
  unwrap(await postPurchaseInvoice(caller, input));
  expect(await posted(company, invoiceId)).toEqual({
    invoice: { status: "Open", postingDate: issued, dateIssued: issued },
    journals: [{ accountingPeriodId: periodId, postingDate: issued }]
  });
});

test("an invoice with no date issued takes the past date it posts on", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company, null);
  unwrap(
    await postPurchaseInvoice(as.apiKey(finance), {
      invoiceId,
      postingDate: issued
    })
  );
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: issued,
    dateIssued: issued
  });
});

test("an invoice posted with no date posts today, keeps its date issued and needs no Edit on Journal Entries", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  unwrap(
    await postPurchaseInvoice(
      as.apiKey({ "invoicing.purchaseInvoices": "all" }),
      { invoiceId }
    )
  );
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

test("a future date, a date before the cutover and a caller without Edit on Journal Entries leave the draft and the books as they were", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  const before = await posted(company, invoiceId);
  expect(before).toEqual({
    invoice: { status: "Draft", postingDate: null, dateIssued: issued },
    journals: []
  });
  for (const [postingDate, caller, reason] of [
    [
      parseDate(company.today).add({ days: 1 }).toString(),
      as.apiKey(finance),
      /after today/i
    ],
    ["2026-10-31", as.apiKey(finance), /before the accounting cutover/i],
    [
      issued,
      as.apiKey({ "invoicing.purchaseInvoices": "all" }),
      /Edit on Journal Entries/i
    ]
  ] as const) {
    const result = await postPurchaseInvoice(caller, {
      invoiceId,
      postingDate
    });
    expect(result).toBeRefused({ message: expect.stringMatching(reason) });
    expect(await posted(company, invoiceId)).toEqual(before);
  }
});

test("the date check and the post refuse a past date for a line that receives stock, before claiming the draft", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  await receiveStock(company, invoiceId);
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  const before = await posted(company, invoiceId);
  for (const refuse of [checkPurchaseInvoicePostingDate, postPurchaseInvoice]) {
    expect(await refuse(caller, input)).toBeRefused({
      message: expect.stringMatching(/receives stock posts today/)
    });
    expect(await posted(company, invoiceId)).toEqual(before);
  }
});

test("a locked period refuses the date before claiming the draft", async ({
  company,
  as
}) => {
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("accountingPeriod")
      .set({ closeStatus: "Locked" })
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const before = await posted(company, invoiceId);
  const result = await postPurchaseInvoice(as.apiKey(finance), {
    invoiceId,
    postingDate: issued
  });
  expect(result).toBeRefused({ message: expect.stringMatching(/is locked/) });
  expect(await posted(company, invoiceId)).toEqual(before);
});

// A caller that cannot stop for a refused date (the Ramp bill sync, the post
// dialog's first offer) asks for today instead, and is told why.
const today = { ifDateRefused: "today" } as const;

test("with the fallback, a date before the cutover posts today and names the date as refused", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  const result = await postPurchaseInvoice(as.apiKey(finance), {
    invoiceId,
    postingDate: "2026-10-31",
    ...today
  });
  expect(unwrap(result)).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: company.today,
    refusedDate: {
      rule: "date",
      reason: expect.stringMatching(/before the accounting cutover/)
    }
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

test("with the fallback, an invoice that receives stock posts today and names the line as refusing", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  await receiveStock(company, invoiceId);
  const result = await postPurchaseInvoice(as.apiKey(finance), {
    invoiceId,
    postingDate: issued,
    ...today
  });
  expect(unwrap(result)).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: company.today,
    refusedDate: {
      rule: "line",
      reason: expect.stringMatching(/receives stock/)
    }
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

test("with the fallback, a caller without Edit on Journal Entries posts today and is told which permission is missing", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  const result = await postPurchaseInvoice(
    as.apiKey({ "invoicing.purchaseInvoices": "all" }),
    { invoiceId, postingDate: issued, ...today }
  );
  expect(unwrap(result)).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: company.today,
    refusedDate: {
      rule: "permission",
      reason: expect.stringMatching(/Edit on Journal Entries/)
    }
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

test("the date check with the fallback answers today and the refusal, and posts nothing", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftExpenseInvoice(company);
  const before = await posted(company, invoiceId);
  const result = await checkPurchaseInvoicePostingDate(as.apiKey(finance), {
    invoiceId,
    postingDate: "2026-10-31",
    ...today
  });
  expect(unwrap(result)).toEqual({
    postingDate: company.today,
    refusedDate: {
      rule: "date",
      reason: expect.stringMatching(/before the accounting cutover/)
    }
  });
  expect(await posted(company, invoiceId)).toEqual(before);
});

// Goods bought on a purchase order: the invoice only clears or accrues goods
// received not invoiced, so it may land in the month the supplier issued it.

/** Turns the invoice's line into 10 parts at `supplierUnitPrice` on the
 *  company's purchase order line, which orders 10 at 10. */
async function billOrderLine(
  company: Company,
  invoiceId: string,
  supplierUnitPrice = 10
) {
  const { db, companyId } = company;
  const line = await db
    .selectFrom("purchaseOrderLine")
    .select(["id", "purchaseOrderId"])
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        accountId: null,
        locationId: company.locationId,
        purchaseOrderId: line.purchaseOrderId,
        purchaseOrderLineId: line.id,
        quantity: 10,
        supplierUnitPrice,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1
      })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", companyId)
      .execute()
  );
}

/** A draft that bills the order's 10 parts, received on `receivedOn`. A
 *  receipt always posts today, so one received in November is moved there:
 *  the receipt, its stock and cost rows, and its journal, the company's only
 *  one so far. A Posted journal refuses a new date, so that one write runs
 *  with triggers off. */
async function draftReceivedInvoice(
  company: Company,
  connect: Connect,
  receivedOn: string,
  supplierUnitPrice = 10
) {
  const { companyId } = company;
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  const receiptId = await receiveFromPurchaseOrder(company);
  if (receivedOn !== company.today) {
    await seedBatch(company, async (trx) => {
      await trx
        .updateTable("receipt")
        .set({ postingDate: receivedOn })
        .where("id", "=", receiptId)
        .where("companyId", "=", companyId)
        .execute();
      for (const ledger of ["itemLedger", "costLedger"] as const) {
        await trx
          .updateTable(ledger)
          .set({ postingDate: receivedOn })
          .where("documentId", "=", receiptId)
          .where("companyId", "=", companyId)
          .execute();
      }
    });
    const untriggered = await connectWithoutTriggers(connect);
    await untriggered
      .updateTable("journal")
      .set({ postingDate: receivedOn, accountingPeriodId: periodId })
      .where("companyId", "=", companyId)
      .execute();
  }
  await billOrderLine(company, invoiceId, supplierUnitPrice);
  return { invoiceId, periodId };
}

/** What the invoice booked to goods received not invoiced, and the stock and
 *  cost rows it wrote. */
async function clearingOf(company: Company, invoiceId: string) {
  const { db, companyId } = company;
  const goodsReceivedNotInvoiced = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select([
      sql<string>`"journal"."postingDate"::text`.as("postingDate"),
      "journalLine.amount"
    ])
    .where("journalLine.companyId", "=", companyId)
    .where("journal.sourceType", "=", "Purchase Invoice")
    .where("journalLine.accountId", "=", company.account("grni"))
    .execute();
  const rowsOf = (ledger: "itemLedger" | "costLedger") =>
    db
      .selectFrom(ledger)
      .select("id")
      .where("companyId", "=", companyId)
      .where("documentId", "=", invoiceId)
      .execute();
  return {
    goodsReceivedNotInvoiced: goodsReceivedNotInvoiced.map((line) => ({
      postingDate: line.postingDate,
      amount: Number(line.amount)
    })),
    stockRows: await rowsOf("itemLedger"),
    costRows: await rowsOf("costLedger")
  };
}

test("an invoice for goods already received at the receipt's price posts on the day the supplier issued it", async ({
  company,
  as,
  connect
}) => {
  const { invoiceId, periodId } = await draftReceivedInvoice(
    company,
    connect,
    "2026-11-20"
  );
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  expect(unwrap(await checkPurchaseInvoicePostingDate(caller, input))).toEqual({
    postingDate: issued
  });
  expect(unwrap(await postPurchaseInvoice(caller, input))).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: issued
  });
  expect(await posted(company, invoiceId)).toEqual({
    invoice: { status: "Open", postingDate: issued, dateIssued: issued },
    journals: [{ accountingPeriodId: periodId, postingDate: issued }]
  });
  // 10 parts received at 10: the payable takes the 100 out of the account.
  expect(await clearingOf(company, invoiceId)).toEqual({
    goodsReceivedNotInvoiced: [{ postingDate: issued, amount: -100 }],
    stockRows: [],
    costRows: []
  });
});

test("an invoice for goods not yet received posts on the day the supplier issued it", async ({
  company,
  as
}) => {
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  await draftReceiptFromPurchaseOrder(company);
  await billOrderLine(company, invoiceId);
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  expect(unwrap(await checkPurchaseInvoicePostingDate(caller, input))).toEqual({
    postingDate: issued
  });
  expect(unwrap(await postPurchaseInvoice(caller, input))).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: issued
  });
  expect(await posted(company, invoiceId)).toEqual({
    invoice: { status: "Open", postingDate: issued, dateIssued: issued },
    journals: [{ accountingPeriodId: periodId, postingDate: issued }]
  });
  // The 100 waits in the account for the receipt.
  expect(await clearingOf(company, invoiceId)).toEqual({
    goodsReceivedNotInvoiced: [{ postingDate: issued, amount: -100 }],
    stockRows: [],
    costRows: []
  });
});

test("an invoice priced apart from its receipt is refused a past date, and posts today with the fallback", async ({
  company,
  as,
  connect
}) => {
  const { invoiceId } = await draftReceivedInvoice(
    company,
    connect,
    "2026-11-20",
    12
  );
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  const before = await posted(company, invoiceId);
  for (const refuse of [checkPurchaseInvoicePostingDate, postPurchaseInvoice]) {
    expect(await refuse(caller, input)).toBeRefused({
      message:
        "An invoice whose price differs from its receipt changes inventory cost, so it posts today."
    });
    expect(await posted(company, invoiceId)).toEqual(before);
  }

  const refusedDate = {
    rule: "line",
    reason:
      "An invoice whose price differs from its receipt changes inventory cost, so it posts today."
  };
  expect(
    unwrap(
      await checkPurchaseInvoicePostingDate(caller, { ...input, ...today })
    )
  ).toEqual({ postingDate: company.today, refusedDate });
  expect(
    unwrap(await postPurchaseInvoice(caller, { ...input, ...today }))
  ).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: company.today,
    refusedDate
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

test("an invoice dated before its goods were received posts today", async ({
  company,
  as,
  connect
}) => {
  const { invoiceId } = await draftReceivedInvoice(
    company,
    connect,
    company.today
  );
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued, ...today };
  const refusedDate = {
    rule: "line",
    reason: `An invoice posts on or after the day its goods were received (${company.today}).`
  };
  expect(unwrap(await checkPurchaseInvoicePostingDate(caller, input))).toEqual({
    postingDate: company.today,
    refusedDate
  });
  expect(unwrap(await postPurchaseInvoice(caller, input))).toEqual({
    invoiceId,
    receiptId: null,
    postingDate: company.today,
    refusedDate
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: company.today,
    dateIssued: issued
  });
});

// An invoice that posted on the wrong day (posted late, or a bill from Ramp
// whose period was locked) is moved, never voided: a void loses its number,
// its payments and its Ramp bill.

/** What the invoice has on each account, by the day it is posted on. */
async function ledgerByDay(company: Company, invoiceId: string) {
  const rows = await company.db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select((eb) => [
      sql<string>`"journal"."postingDate"::text`.as("postingDate"),
      "journalLine.accountId",
      eb.fn.sum<string>("journalLine.amount").as("amount")
    ])
    .where("journalLine.companyId", "=", company.companyId)
    .where("journalLine.documentId", "=", invoiceId)
    .groupBy(["journal.postingDate", "journalLine.accountId"])
    .execute();
  const byDay: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    (byDay[row.postingDate] ??= {})[row.accountId ?? ""] = Number(row.amount);
  }
  return byDay;
}

/** An expense invoice issued in November and posted today. */
async function postedLate(
  company: Company,
  caller: Parameters<typeof postPurchaseInvoice>[0]
) {
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  unwrap(await postPurchaseInvoice(caller, { invoiceId }));
  const ledger = (await ledgerByDay(company, invoiceId))[company.today];
  if (!ledger) throw new Error("The invoice posted no journal today");
  const zero = Object.fromEntries(Object.keys(ledger).map((id) => [id, 0]));
  return { invoiceId, periodId, ledger, zero };
}

test("a posted invoice moves to the day the supplier issued it: the day it leaves nets to zero and the new day holds the posting", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId, ledger, zero } = await postedLate(company, caller);
  expect(
    unwrap(
      await changePurchaseInvoicePostingDate(caller, {
        invoiceId,
        postingDate: issued
      })
    )
  ).toMatchObject({
    invoiceId,
    previousPostingDate: company.today,
    postingDate: issued
  });
  expect(await ledgerByDay(company, invoiceId)).toEqual({
    [company.today]: zero,
    [issued]: ledger
  });
  expect((await posted(company, invoiceId)).invoice).toEqual({
    status: "Open",
    postingDate: issued,
    dateIssued: issued
  });
  // A payment reads what the invoice's payable carries from these lines: the
  // 60 it posted, once.
  const payable = await company.db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<string>("amount").as("amount"))
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", invoiceId)
    .where("description", "=", "Accounts Payable")
    .executeTakeFirstOrThrow();
  expect(Math.abs(Number(payable.amount))).toBe(60);
});

test("a moved invoice moves again from the day it is on, and a void then leaves nothing on any day", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId, ledger, zero } = await postedLate(company, caller);
  const earlier = "2026-11-15";
  for (const postingDate of [issued, earlier]) {
    unwrap(
      await changePurchaseInvoicePostingDate(caller, { invoiceId, postingDate })
    );
  }
  expect(await ledgerByDay(company, invoiceId)).toEqual({
    [company.today]: zero,
    [issued]: zero,
    [earlier]: ledger
  });
  unwrap(await voidPurchaseInvoice(caller, { invoiceId }));
  const voided = await ledgerByDay(company, invoiceId);
  const total: Record<string, number> = {};
  for (const day of Object.values(voided)) {
    for (const [accountId, amount] of Object.entries(day)) {
      total[accountId] = (total[accountId] ?? 0) + amount;
    }
  }
  expect(total).toEqual(zero);
});

test("a move is refused for the day the invoice is already on, a date before the cutover, a locked period, a line that receives stock and a caller without Edit on Journal Entries", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId, periodId } = await postedLate(company, caller);
  const before = await ledgerByDay(company, invoiceId);
  const refused = async (
    by: typeof caller,
    postingDate: string,
    reason: RegExp
  ) => {
    const result = await changePurchaseInvoicePostingDate(by, {
      invoiceId,
      postingDate
    });
    expect(result).toBeRefused({ message: expect.stringMatching(reason) });
    expect(await ledgerByDay(company, invoiceId)).toEqual(before);
  };
  await refused(caller, company.today, /already posted on/);
  await refused(caller, "2026-10-31", /before the accounting cutover/i);
  await refused(
    as.apiKey({ "invoicing.purchaseInvoices": "all" }),
    issued,
    /Edit on Journal Entries/i
  );
  await receiveStock(company, invoiceId);
  await refused(caller, issued, /receives stock posts today/);
  // The period is checked before the lines.
  await seedBatch(company, (trx) =>
    trx
      .updateTable("accountingPeriod")
      .set({ closeStatus: "Locked" })
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  await refused(caller, issued, /is locked/);
});

/** Pays 30 of the invoice's 60 with a disbursement posted on `date`. */
async function payPart(company: Company, invoiceId: string, date: string) {
  const paymentId = `${company.prefix}-disbursement`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-2",
        paymentType: "Disbursement",
        supplierId: company.supplierId,
        paymentDate: date,
        postingDate: date,
        currencyCode: "USD",
        totalAmount: 30,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: 30,
        appliedAmount: 30,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: date,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
}

const balanceOf = async (company: Company, invoiceId: string) =>
  Number(
    (
      await company.db
        .selectFrom("purchaseInvoices")
        .select("balance")
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).balance
  );

test("a part-paid invoice moves to a day on or before its payment and keeps its balance, and is refused a day after it", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId } = await postedLate(company, caller);
  const move = (postingDate: string) =>
    changePurchaseInvoicePostingDate(caller, { invoiceId, postingDate });
  unwrap(await move("2026-11-15"));
  await payPart(company, invoiceId, "2026-11-20");
  unwrap(await move("2026-11-20"));
  // 60 invoiced, 30 paid.
  expect(await balanceOf(company, invoiceId)).toBe(30);
  expect(await move("2026-11-21")).toBeRefused({
    message: expect.stringMatching(/first paid on 2026-11-20/)
  });
  expect((await posted(company, invoiceId)).invoice.postingDate).toBe(
    "2026-11-20"
  );
  expect(await balanceOf(company, invoiceId)).toBe(30);
});

test("a line of a moved invoice still changes account, on the day the invoice moved to", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId, ledger } = await postedLate(company, caller);
  unwrap(
    await changePurchaseInvoicePostingDate(caller, {
      invoiceId,
      postingDate: issued
    })
  );
  const line = await company.db
    .selectFrom("purchaseInvoiceLine")
    .select(["id", "accountId"])
    .where("invoiceId", "=", invoiceId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const to = `${company.prefix}-moved-to`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("account")
      .values({
        id: to,
        name: "moved-to",
        class: "Expense",
        incomeBalance: "Income Statement",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute()
  );
  const change = await changeInvoiceLineAccount(company.service, {
    side: "purchase",
    invoiceId,
    lineId: line.id,
    accountId: to
  });
  expect(change.postingDate).toBe(issued);
  const from = line.accountId ?? "";
  expect((await ledgerByDay(company, invoiceId))[issued]).toEqual({
    ...ledger,
    [from]: 0,
    [to]: ledger[from]
  });
});

/** Sets the close status of the period that holds `date`. */
const setPeriod = (
  company: Company,
  date: string,
  closeStatus: "Open" | "Locked" | "Closed"
) =>
  seedBatch(company, (trx) =>
    trx
      .updateTable("accountingPeriod")
      .set({ closeStatus })
      .where("companyId", "=", company.companyId)
      .where("startDate", "<=", date)
      .where("endDate", ">=", date)
      .execute()
  );

// A move writes into two periods: the one the invoice leaves and the one it
// arrives in. Neither may be shut.
test("a move is refused while the period it arrives in is closed, or the period it leaves is locked", async ({
  company,
  as
}) => {
  const caller = as.apiKey(finance);
  const { invoiceId } = await postedLate(company, caller);
  const before = await ledgerByDay(company, invoiceId);
  const move = () =>
    changePurchaseInvoicePostingDate(caller, {
      invoiceId,
      postingDate: issued
    });

  await setPeriod(company, issued, "Closed");
  expect(await move()).toBeRefused({
    message: expect.stringMatching(/is closed/)
  });
  await setPeriod(company, issued, "Open");

  await setPeriod(company, company.today, "Locked");
  expect(await move()).toBeRefused({
    message: expect.stringMatching(
      /is locked\. Unlock it before changing the posting date/
    )
  });
  expect(await ledgerByDay(company, invoiceId)).toEqual(before);
  expect((await posted(company, invoiceId)).invoice.postingDate).toBe(
    company.today
  );
});

// These rows carry a date of their own that the move does not change, or read
// the posted lines in place.
for (const [what, reason, add] of [
  [
    "moved stock",
    /moved stock or cost/,
    (company: Company, invoiceId: string) =>
      withoutTriggers(company.db, (trx) =>
        trx
          .insertInto("itemLedger")
          .values({
            companyId: company.companyId,
            entryType: "Positive Adjmt.",
            documentType: "Purchase Invoice",
            documentId: invoiceId,
            itemId: company.partId,
            quantity: 1,
            postingDate: company.today,
            createdBy: USER
          })
          .execute()
      )
  ],
  [
    "booked a cost layer",
    /moved stock or cost/,
    (company: Company, invoiceId: string) =>
      withoutTriggers(company.db, (trx) =>
        trx
          .insertInto("costLedger")
          .values({
            companyId: company.companyId,
            costLedgerType: "Direct Cost",
            itemLedgerType: "Purchase",
            documentType: "Purchase Invoice",
            documentId: invoiceId,
            itemId: company.partId,
            quantity: 1,
            cost: 60,
            postingDate: company.today
          })
          .execute()
      )
  ],
  [
    "charged a project",
    /charged to a project/,
    (company: Company, invoiceId: string) =>
      withoutTriggers(company.db, (trx) =>
        trx
          .insertInto("projectLedger")
          .values({
            companyId: company.companyId,
            projectId: `${company.prefix}-project`,
            costType: "Other Direct",
            amount: 60,
            documentType: "Purchase Invoice",
            documentId: invoiceId,
            postingDate: company.today,
            createdBy: USER
          })
          .execute()
      )
  ],
  [
    "is read by an intercompany elimination",
    /Intercompany eliminations read/,
    (company: Company, invoiceId: string) =>
      withoutTriggers(company.db, async (trx) => {
        const line = await trx
          .selectFrom("journalLine")
          .select(["id", "accountId"])
          .where("companyId", "=", company.companyId)
          .where("documentId", "=", invoiceId)
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("intercompanyEliminationLine")
          .values({
            companyId: company.companyId,
            intercompanyTransactionId: `${company.prefix}-ic`,
            journalLineId: line.id,
            accountId: line.accountId ?? company.account("payables"),
            amount: 60,
            role: "Control",
            createdBy: USER
          })
          .execute();
      })
  ]
] as const) {
  test(`a move is refused for an invoice that ${what}`, async ({
    company,
    as
  }) => {
    const caller = as.apiKey(finance);
    const { invoiceId } = await postedLate(company, caller);
    await add(company, invoiceId);
    const before = await ledgerByDay(company, invoiceId);

    const result = await changePurchaseInvoicePostingDate(caller, {
      invoiceId,
      postingDate: issued
    });

    expect(result).toBeRefused({ message: expect.stringMatching(reason) });
    expect(await ledgerByDay(company, invoiceId)).toEqual(before);
  });
}
