// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company loads its open invoices, memos and payments on their own dates before
// the accounting cutover.

import {
  getCutoverOpenItems,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { parseDate } from "@internationalized/date";
import {
  createUnbookedCompany,
  glBalance,
  pay
} from "@tests/helpers/accounting-activation";
import {
  type Company,
  stampCutover,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import {
  draftCreditMemo,
  draftReceiptFromPurchaseOrder,
  draftServiceInvoice,
  draftSuppliesInvoice,
  receiveFromPurchaseOrder,
  shipSalesOrder,
  stockPart
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { createLease } from "@tests/helpers/lease";
import { createProjectCompany } from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import * as operations from "~/modules/invoicing/invoicing.server";
import {
  deleteForceDeleteDocument,
  getForceDeleteDocument,
  getArAging,
  getApAging,
  postMemo,
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice,
  unapplyForceDeleteSettlements
} from "~/modules/invoicing/invoicing.service";
import {
  createLeaseInvoices,
  postLeaseAction,
  resolveForceDeleteReversalAccounting
} from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";

// The invoice was issued before, and is due after, the date it posts on.
const DATES = { dateIssued: "2026-01-05", dateDue: "2026-03-20" };
const POSTED = "2026-01-31";

const day = (company: Company, days: number) =>
  parseDate(company.today).add({ days }).toString();

/** The postings of a document, each with the date it was asked to post on. */
const postings = {
  salesInvoice: (
    f: Pick<Company, "ctx">,
    invoiceId: string,
    postingDate?: string
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-sales-invoice",
      { type: "post" as const, invoiceId, postingDate },
      postSalesInvoice
    ),
  purchaseInvoice: (
    f: Pick<Company, "ctx">,
    invoiceId: string,
    postingDate?: string
  ) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post" as const, invoiceId, postingDate },
      postPurchaseInvoice
    ),
  memo: (f: Pick<Company, "ctx">, memoId: string, postingDate?: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-memo",
      { type: "post" as const, memoId, postingDate },
      postMemo
    )
};

const voids = {
  salesInvoice: (f: Pick<Company, "ctx">, invoiceId: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-sales-invoice",
      { type: "void" as const, invoiceId, postingDate: "2026-02-01" },
      postSalesInvoice
    ),
  purchaseInvoice: (f: Pick<Company, "ctx">, invoiceId: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "void" as const, invoiceId, postingDate: "2026-02-01" },
      postPurchaseInvoice
    ),
  memo: (f: Pick<Company, "ctx">, memoId: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-memo",
      { type: "void" as const, memoId, postingDate: "2026-02-01" },
      postMemo
    )
};

type DraftCompany = Pick<
  Company,
  | "db"
  | "prefix"
  | "companyId"
  | "customerId"
  | "supplierId"
  | "serviceId"
  | "today"
> & { account: (name: "supplies") => string };

const drafts = {
  salesInvoice: (f: DraftCompany) => draftServiceInvoice(f, DATES),
  purchaseInvoice: (f: DraftCompany) => draftSuppliesInvoice(f, DATES),
  memo: (f: DraftCompany) => draftCreditMemo(f, DATES.dateIssued)
};
const documents = ["salesInvoice", "purchaseInvoice", "memo"] as const;

const datesOf = (
  f: Company,
  table: "salesInvoice" | "purchaseInvoice",
  id: string
) =>
  f.db
    .selectFrom(table)
    .select([
      "status",
      sql<string | null>`"postingDate"::text`.as("postingDate"),
      sql<string | null>`"dateIssued"::text`.as("dateIssued"),
      sql<string | null>`"dateDue"::text`.as("dateDue")
    ])
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

const journalsOf = (f: Pick<Company, "db" | "companyId">) =>
  f.db
    .selectFrom("journal")
    .select([
      "status",
      "accountingPeriodId",
      sql<string>`"postingDate"::text`.as("postingDate")
    ])
    .where("companyId", "=", f.companyId)
    .orderBy("createdAt")
    .execute();

/** Enables accounting at the company's cutover date, from this trial balance. */
async function enable(
  company: Awaited<ReturnType<typeof createUnbookedCompany>>,
  lines: { accountId: string; debit: number; credit: number }[]
) {
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await saveOpeningTrialBalance(company.db, { ...args, userId: USER, lines });
  await company.db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );
}

async function rowCounts(f: Company) {
  const counts: Record<string, number> = {};
  for (const table of [
    "journal",
    "itemLedger",
    "costLedger",
    "shipment",
    "receipt"
  ] as const) {
    const row = await f.db
      .selectFrom(table)
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    counts[table] = row.count;
  }
  return counts;
}

test("a backdated sales invoice posts on the date and keeps its issue and due dates", async ({
  company
}) => {
  const id = await drafts.salesInvoice(company);
  unwrap(await postings.salesInvoice(company, id, POSTED));

  expect(await datesOf(company, "salesInvoice", id)).toEqual({
    status: "Submitted",
    postingDate: POSTED,
    ...DATES
  });
  expect(await journalsOf(company)).toEqual([
    { status: "Provisional", accountingPeriodId: null, postingDate: POSTED }
  ]);
});

// Creating an invoice with no issue date sets it to the day it is created.
for (const [name, dateIssued] of [
  ["no issue date", undefined],
  ["an issue date after it", "2026-11-30"]
] as const) {
  test(`a backdated invoice with ${name} is issued on the date, and due Net 30 from it`, async ({
    company
  }) => {
    const sales = await draftServiceInvoice(company, { dateIssued });
    unwrap(await postings.salesInvoice(company, sales, POSTED));
    const purchase = await draftSuppliesInvoice(company, { dateIssued });
    unwrap(await postings.purchaseInvoice(company, purchase, POSTED));
    const dates = {
      postingDate: POSTED,
      dateIssued: POSTED,
      dateDue: "2026-03-02"
    };
    expect(await datesOf(company, "salesInvoice", sales)).toMatchObject(dates);
    expect(await datesOf(company, "purchaseInvoice", purchase)).toMatchObject(
      dates
    );
  });
}

test("a backdated sales invoice takes the tax components of the date it is issued", async ({
  company
}) => {
  const code = `${company.prefix}-tax`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ taxReceivedAccount: company.account("grni") })
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("taxCode")
      .values({
        id: code,
        name: code,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("taxCodeComponent")
      .values(
        [
          { name: "Old", effectiveDate: null, expirationDate: "2026-06-30" },
          { name: "New", effectiveDate: "2026-07-01", expirationDate: null }
        ].map((component, index) => ({
          ...component,
          id: `${code}-${index}`,
          taxCodeId: code,
          taxPercent: 0.1,
          sequence: index + 1,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const id = await draftServiceInvoice(company, { dateIssued: "2026-11-30" });
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({ taxCodeId: code, taxPercent: 0.1 })
      .where("invoiceId", "=", id)
      .execute()
  );
  unwrap(await postings.salesInvoice(company, id, POSTED));
  const rows = await company.db
    .selectFrom("taxLedger")
    .innerJoin(
      "taxCodeComponent",
      "taxCodeComponent.id",
      "taxLedger.taxCodeComponentId"
    )
    .select([
      "taxCodeComponent.name",
      sql<string>`"taxLedger"."postingDate"::text`.as("postingDate")
    ])
    .where("taxLedger.companyId", "=", company.companyId)
    .execute();
  expect(rows).toEqual([{ name: "Old", postingDate: POSTED }]);
});

test("a backdated purchase invoice posts on the date and keeps its issue and due dates", async ({
  company
}) => {
  const id = await drafts.purchaseInvoice(company);
  unwrap(await postings.purchaseInvoice(company, id, POSTED));

  expect(await datesOf(company, "purchaseInvoice", id)).toEqual({
    status: "Open",
    postingDate: POSTED,
    ...DATES
  });
  expect(await journalsOf(company)).toEqual([
    { status: "Provisional", accountingPeriodId: null, postingDate: POSTED }
  ]);
});

test("AR and AP aging use the migrated due date and issue date for their respective report methods", async ({
  company,
  client
}) => {
  const sales = await drafts.salesInvoice(company);
  const purchase = await drafts.purchaseInvoice(company);
  unwrap(await postings.salesInvoice(company, sales, POSTED));
  unwrap(await postings.purchaseInvoice(company, purchase, POSTED));

  // On March 30 the supplied due date is 10 days overdue and the issue
  // date is 84 days old. Aging from the posting date would give 58 days.
  for (const [getAging, amount] of [
    [getArAging, 100],
    [getApAging, 60]
  ] as const) {
    for (const [agingMethod, bucket] of [
      ["dueDate", "bucket1"],
      ["documentDate", "bucket3"]
    ] as const) {
      const { data, error } = await getAging(
        client,
        company.companyId,
        "2026-03-30",
        { agingMethod }
      );
      expect(error).toBeNull();
      expect(data).toEqual([
        expect.objectContaining({ [bucket]: amount, total: amount })
      ]);
    }
  }
});

test("a backdated memo posts on the date and keeps its memo date", async ({
  company
}) => {
  const id = await drafts.memo(company);
  unwrap(await postings.memo(company, id, POSTED));

  const memo = await company.db
    .selectFrom("memo")
    .select([
      "status",
      sql<string>`"postingDate"::text`.as("postingDate"),
      sql<string>`"memoDate"::text`.as("memoDate")
    ])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  expect(memo).toEqual({
    status: "Posted",
    postingDate: POSTED,
    memoDate: DATES.dateIssued
  });
  expect(await journalsOf(company)).toEqual([
    { status: "Provisional", accountingPeriodId: null, postingDate: POSTED }
  ]);
});

test("a posted memo is refused on another date, and answers as posted on its own", async ({
  company
}) => {
  const id = await drafts.memo(company);
  unwrap(await postings.memo(company, id));
  const posted = await postings.memo(company, id, POSTED);
  expect(posted.error?.status).toBe(409);
  expect(posted.error?.message).toMatch(/replacement draft/);
  unwrap(await postings.memo(company, id, company.today));
  expect(await journalsOf(company)).toHaveLength(1);
});

test("the enable counts what was backdated before its cutover date, and not what posts on it", async ({
  company
}) => {
  const sales = await drafts.salesInvoice(company);
  unwrap(await postings.salesInvoice(company, sales, company.beforeCutover));
  const purchase = await drafts.purchaseInvoice(company);
  unwrap(
    await postings.purchaseInvoice(company, purchase, company.beforeCutover)
  );
  const memo = await drafts.memo(company);
  unwrap(await postings.memo(company, memo, company.beforeCutover));

  const readAt = (cutoverDate: string) =>
    getCutoverOpenItems(company.db, {
      companyId: company.companyId,
      cutoverDate
    });
  const counted = await readAt(company.cutoverDate);
  expect(counted.map((item) => [item.openItemType, item.amount])).toEqual(
    expect.arrayContaining([
      ["Receivable", 100],
      ["Payable", 60],
      ["Receivable", -20]
    ])
  );
  expect(counted).toHaveLength(3);
  expect(await readAt(company.beforeCutover)).toEqual([]);
});

test("a payment dated after a backdated invoice settles it", async ({
  company
}) => {
  const invoiceId = await drafts.salesInvoice(company);
  unwrap(await postings.salesInvoice(company, invoiceId, POSTED));
  const paymentId = `${company.prefix}-payment`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-1",
        paymentType: "Receipt",
        customerId: company.customerId,
        paymentDate: "2026-02-10",
        currencyCode: "USD",
        totalAmount: 40,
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
        targetSalesInvoiceId: invoiceId,
        sourceAmount: 40,
        appliedAmount: 40,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: "2026-02-10",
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
  const openItems = await getCutoverOpenItems(company.db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(openItems.map((item) => [item.openItemType, item.amount])).toEqual([
    ["Receivable", 60]
  ]);
});

for (const document of documents) {
  test(`a ${document} cannot post after today`, async ({ company }) => {
    const id = await drafts[document](company);
    const posted = await postings[document](company, id, day(company, 1));
    expect(posted.error?.status).toBe(400);
    expect(posted.error?.message).toMatch(/after today/);
    expect(await journalsOf(company)).toEqual([]);
  });

  // A purchase invoice of expense lines may: purchase-invoice-posting-date.test.ts.
  if (document !== "purchaseInvoice") {
    test(`a ${document} cannot post on a past date once accounting is enabled`, async ({
      company
    }) => {
      await stampCutover(company);
      const id = await drafts[document](company);
      const posted = await postings[document](company, id, day(company, -1));
      expect(posted.error?.status).toBe(400);
      expect(posted.error?.message).toMatch(/Accounting is enabled/);
      expect(await journalsOf(company)).toEqual([]);

      // Today's own date is not a past date.
      unwrap(await postings[document](company, id, company.today));
      expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual(
        [company.today]
      );
    });
  }

  test(`a ${document} posts on today's date when it is given none`, async ({
    company
  }) => {
    const id = await drafts[document](company);
    unwrap(await postings[document](company, id));
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      company.today
    ]);
  });

  // A void on a later date would survive the enable without its posting.
  test(`a ${document} backdated, voided and then opened at a later cutover leaves nothing in the books`, async ({
    db
  }) => {
    const company = await createUnbookedCompany(db);
    const f = { ...company, account: () => company.account("travel") };
    const id = await drafts[document](f);
    unwrap(await postings[document](f, id, company.beforeCutover));
    // The date a void is sent is ignored.
    unwrap(await voids[document](f, id));
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      company.beforeCutover,
      company.beforeCutover
    ]);

    await enable(company, [
      { accountId: company.account("bank"), debit: 10, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 0, credit: 10 }
    ]);
    const statuses = (await journalsOf(company)).map((row) => row.status);
    expect(statuses.sort()).toEqual(["Posted", "Superseded", "Superseded"]);
    expect([
      await glBalance(company, "receivables"),
      await glBalance(company, "payables"),
      await glBalance(company, "sales"),
      await glBalance(company, "travel"),
      await glBalance(company, "bank")
    ]).toEqual([0, 0, 0, 0, 10]);
  });

  test(`a void of a ${document} after accounting is enabled takes today's date`, async ({
    company
  }) => {
    await stampCutover(company);
    const id = await drafts[document](company);
    unwrap(await postings[document](company, id));
    unwrap(await voids[document](company, id));
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      company.today,
      company.today
    ]);
  });

  test(`a ${document} is refused when accounting is enabled while it posts on a past date`, async ({
    company
  }) => {
    const id = await drafts[document](company);
    // The enable commits as the posting opens its transaction.
    const db = new Proxy(company.db, {
      get(target, key) {
        if (key === "transaction") {
          return () => ({
            execute: async (
              run: Parameters<
                ReturnType<typeof target.transaction>["execute"]
              >[0]
            ) => {
              await stampCutover(company);
              return target.transaction().execute(run);
            }
          });
        }
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    const racing = { ...company, ctx: { ...company.ctx, db } };
    const posted = await postings[document](racing, id, day(company, -1));
    // An invoice sees the enable inside its transaction; a memo before it.
    expect(posted.error?.message).toMatch(
      /^(Accounting was just set up\. Post the document again\.|Accounting is enabled\. A document posts on today's date\.)$/
    );
    expect(await journalsOf(company)).toEqual([]);
  });
}

test("a payment before the cutover, voided and then opened at it, leaves its invoice open and no cash", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const date = company.beforeCutover;
  const invoiceId = await draftServiceInvoice(company, DATES);
  unwrap(await postings.salesInvoice(company, invoiceId, date));
  const paymentId = await pay(company, { id: "pay-1", invoiceId, amount: 40 });
  await seedBatch(company, (trx) =>
    trx
      .updateTable("payment")
      .set({ paymentDate: date, postingDate: date })
      .where("id", "=", paymentId)
      .execute()
  );
  for (const type of ["post", "void"] as const) {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-payment",
        { type, paymentId },
        postPayment
      )
    );
  }
  await enable(company, [
    { accountId: company.account("receivables"), debit: 100, credit: 0 },
    { accountId: company.account("retained-earnings"), debit: 0, credit: 100 }
  ]);
  expect([
    await glBalance(company, "receivables"),
    await glBalance(company, "bank"),
    await glBalance(company, "migration-clearing")
  ]).toEqual([100, 0, 0]);
});

test("voiding a payment unapplied after its posting date opens with zero receivables and write-off expense", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { companyId, beforeCutover } = company;
  const writeOffExpense = "travel";
  const invoiceId = await draftServiceInvoice(company);
  unwrap(await postings.salesInvoice(company, invoiceId, beforeCutover));
  const paymentId = await pay(
    { ...company, today: beforeCutover },
    { id: "pay-1", invoiceId, amount: 90 }
  );
  await db
    .updateTable("accountDefault")
    .set({ customerWriteOffAccount: company.account(writeOffExpense) })
    .where("companyId", "=", companyId)
    .execute();
  await db
    .updateTable("invoiceSettlement")
    .set({ writeOffAmount: 5 })
    .where("companyId", "=", companyId)
    .where("paymentId", "=", paymentId)
    .execute();
  const payment = (type: "post" | "void") =>
    invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type, paymentId },
      postPayment
    );
  unwrap(await payment("post"));

  const invoice = () =>
    getForceDeleteDocument(db, {
      companyId,
      documentType: "salesInvoice",
      documentId: invoiceId
    });
  const accounting = await resolveForceDeleteReversalAccounting(
    db,
    company.ctx
  );
  await unapplyForceDeleteSettlements(db, {
    companyId,
    userId: USER,
    document: (await invoice())!,
    accounting
  });
  unwrap(await voids.salesInvoice(company, invoiceId));
  const document = (await invoice())!;
  await db.transaction().execute((trx) =>
    deleteForceDeleteDocument(trx, {
      companyId,
      userId: USER,
      document,
      reversal: null
    })
  );
  unwrap(await payment("void"));

  await enable(company, []);
  expect([
    await glBalance(company, "receivables"),
    await glBalance(company, writeOffExpense)
  ]).toEqual([0, 0]);
  const paymentJournals = await db
    .selectFrom("journal")
    .select(["postingDate", "status"])
    .where("companyId", "=", companyId)
    .where("sourceType", "=", "Payment")
    .orderBy("postingDate")
    .execute();
  expect(paymentJournals).toEqual([
    { postingDate: beforeCutover, status: "Superseded" },
    { postingDate: beforeCutover, status: "Superseded" },
    { postingDate: company.today, status: "Posted" },
    { postingDate: company.today, status: "Posted" }
  ]);
});

test("a posting date that is not a calendar date is refused", async ({
  company
}) => {
  const id = await drafts.memo(company);
  const posted = await postings.memo(company, id, "2026-02-30");
  expect(posted.error).toMatchObject({
    status: 400,
    message: "Invalid input — postingDate: Invalid ISO date"
  });
  expect(await journalsOf(company)).toEqual([]);
});

/** Stage an invoice posted on a previous day, before voiding it today. */
async function dateStockInvoice(
  company: Company,
  table: "salesInvoice" | "purchaseInvoice",
  id: string
) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable(table)
      .set({ postingDate: company.beforeCutover })
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .execute();
    for (const ledger of ["itemLedger", "costLedger"] as const) {
      await trx
        .updateTable(ledger)
        .set({ postingDate: company.beforeCutover })
        .where("documentId", "=", id)
        .where("companyId", "=", company.companyId)
        .execute();
    }
    await trx
      .updateTable("journal")
      .set({ postingDate: company.beforeCutover })
      .where("companyId", "=", company.companyId)
      .execute();
  });
}

test("a backdated sales invoice cannot move stock", async ({ company }) => {
  await stockPart(company, 7);
  const id = await drafts.salesInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        locationId: company.locationId,
        methodType: "Pull from Inventory"
      })
      .where("invoiceId", "=", id)
      .execute()
  );
  const before = await rowCounts(company);
  const posted = await postings.salesInvoice(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/cannot move stock/);
  expect(await rowCounts(company)).toEqual(before);

  // The same invoice posts today.
  unwrap(await postings.salesInvoice(company, id));

  await dateStockInvoice(company, "salesInvoice", id);
  unwrap(await voids.salesInvoice(company, id));
  expect((await journalsOf(company)).at(-1)?.postingDate).toBe(company.today);
  const reversed = await company.db
    .selectFrom("itemLedger")
    .select("postingDate")
    .where("documentId", "=", id)
    .where("companyId", "=", company.companyId)
    .where("quantity", ">", 0)
    .executeTakeFirstOrThrow();
  expect(reversed.postingDate).toBe(company.today);
});

test("a backdated sales invoice cannot relieve the cost of a made item", async ({
  company
}) => {
  await stockPart(company, 7);
  const id = await drafts.salesInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        locationId: company.locationId,
        methodType: "Make to Order"
      })
      .where("invoiceId", "=", id)
      .execute()
  );
  const posted = await postings.salesInvoice(company, id, POSTED);
  expect(posted.error?.message).toMatch(/cannot move stock/);
});

test("a backdated purchase invoice cannot move stock", async ({ company }) => {
  const id = await drafts.purchaseInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        accountId: null,
        itemId: company.partId,
        locationId: company.locationId,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1
      })
      .where("invoiceId", "=", id)
      .execute()
  );
  const before = await rowCounts(company);
  const posted = await postings.purchaseInvoice(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/cannot move stock/);
  expect(await rowCounts(company)).toEqual(before);

  // The same invoice posts today.
  unwrap(await postings.purchaseInvoice(company, id));

  await dateStockInvoice(company, "purchaseInvoice", id);
  unwrap(await voids.purchaseInvoice(company, id));
  expect((await journalsOf(company)).at(-1)?.postingDate).toBe(company.today);
  for (const ledger of ["itemLedger", "costLedger"] as const) {
    const reversed = await company.db
      .selectFrom(ledger)
      .select("postingDate")
      .where("documentId", "=", id)
      .where("companyId", "=", company.companyId)
      .where("quantity", "<", 0)
      .executeTakeFirstOrThrow();
    expect(reversed.postingDate).toBe(company.today);
  }
});

test("a purchase invoice that only adjusted the cost of a receipt voids today", async ({
  company
}) => {
  const receiptId = await receiveFromPurchaseOrder(company);
  const line = await company.db
    .selectFrom("receiptLine")
    .select("lineId")
    .where("receiptId", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const id = await drafts.purchaseInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        accountId: null,
        itemId: company.partId,
        locationId: company.locationId,
        purchaseOrderId: company.prefix + "-po-1",
        purchaseOrderLineId: line.lineId,
        quantity: 10,
        supplierUnitPrice: 12,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1
      })
      .where("invoiceId", "=", id)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  unwrap(await postings.purchaseInvoice(company, id));
  const adjustment = await company.db
    .selectFrom("costLedger")
    .select("cost")
    .where("documentId", "=", id)
    .where("companyId", "=", company.companyId)
    .where("adjustment", "=", true)
    .executeTakeFirstOrThrow();
  expect(Number(adjustment.cost)).toBe(20);
  await dateStockInvoice(company, "purchaseInvoice", id);
  unwrap(await voids.purchaseInvoice(company, id));
  expect((await journalsOf(company)).at(-1)?.postingDate).toBe(company.today);
});

test("a backdated invoice cannot bill an order line", async ({ company }) => {
  await stockPart(company, 7);
  await shipSalesOrder(company);
  const salesLine = await company.db
    .selectFrom("salesOrderLine")
    .select(["id", "salesOrderId"])
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const sales = await drafts.salesInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        invoiceLineType: "Part",
        itemId: company.partId,
        salesOrderId: salesLine.salesOrderId,
        salesOrderLineId: salesLine.id
      })
      .where("invoiceId", "=", sales)
      .execute()
  );
  await draftReceiptFromPurchaseOrder(company);
  const purchaseLine = await company.db
    .selectFrom("purchaseOrderLine")
    .select(["id", "purchaseOrderId"])
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const purchase = await drafts.purchaseInvoice(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoiceLine")
      .set({
        invoiceLineType: "Part",
        accountId: null,
        itemId: company.partId,
        locationId: company.locationId,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        conversionFactor: 1,
        purchaseOrderId: purchaseLine.purchaseOrderId,
        purchaseOrderLineId: purchaseLine.id
      })
      .where("invoiceId", "=", purchase)
      .execute()
  );
  const before = await rowCounts(company);
  for (const posted of [
    await postings.salesInvoice(company, sales, POSTED),
    await postings.purchaseInvoice(company, purchase, POSTED)
  ]) {
    expect(posted.error?.status).toBe(400);
    expect(posted.error?.message).toMatch(/cannot bill an order line/);
  }
  expect(await rowCounts(company)).toEqual(before);
});

test("a backdated purchase invoice cannot acquire a fixed asset", async ({
  company
}) => {
  const id = await drafts.purchaseInvoice(company);
  const assetId = `${company.prefix}-asset`;
  const accountId = company.account("filler");
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: `${assetId}-class`,
        name: "Equipment",
        assetAccountId: accountId,
        accumulatedDepreciationAccountId: accountId,
        depreciationExpenseAccountId: accountId,
        writeOffAccountId: accountId,
        writeDownAccountId: accountId,
        lossOnDisposalAccountId: accountId,
        gainOnDisposalAccountId: accountId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: assetId,
        fixedAssetId: "FA-1",
        name: "Lathe",
        status: "Draft",
        fixedAssetClassId: `${assetId}-class`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("purchaseInvoiceLine")
      .set({ invoiceLineType: "Fixed Asset", accountId: null, assetId })
      .where("invoiceId", "=", id)
      .execute();
  });
  const posted = await postings.purchaseInvoice(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/fixed asset/);
  const asset = await company.db
    .selectFrom("fixedAsset")
    .select("status")
    .where("id", "=", assetId)
    .executeTakeFirstOrThrow();
  expect(asset.status).toBe("Draft");
});

test("a backdated sales invoice cannot dispose of a fixed asset", async ({
  company
}) => {
  const id = await drafts.salesInvoice(company);
  const assetId = `${company.prefix}-asset`;
  const accountId = company.account("filler");
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: `${assetId}-class`,
        name: "Equipment",
        assetAccountId: accountId,
        accumulatedDepreciationAccountId: accountId,
        depreciationExpenseAccountId: accountId,
        writeOffAccountId: company.account("supplies"),
        writeDownAccountId: accountId,
        lossOnDisposalAccountId: company.account("supplies"),
        gainOnDisposalAccountId: company.account("sales"),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: assetId,
        fixedAssetId: "FA-1",
        name: "Lathe",
        status: "Active",
        acquisitionCost: 500,
        fixedAssetClassId: `${assetId}-class`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("salesInvoiceLine")
      .set({ invoiceLineType: "Fixed Asset", itemId: null, assetId })
      .where("invoiceId", "=", id)
      .execute();
  });
  const posted = await postings.salesInvoice(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/fixed asset/);
});

test("a backdated purchase invoice cannot build a Capitalize project's asset", async ({
  db
}) => {
  const project = await createProjectCompany(db, { costTreatment: "Expense" });
  const { fixedAssetId } = await project.addCapitalAsset({
    status: "Under Construction",
    finalAssetElement: true
  });
  const { locationId } = await project.addStockedItem("filler", {
    quantity: 1,
    unitCost: 1
  });
  const { supplierId } = await project.addPurchaseOrder("late", {
    locationId,
    lines: []
  });
  const { invoiceId } = await project.addPurchaseInvoice("late", {
    supplierId,
    lines: [
      {
        invoiceLineType: "G/L Account",
        accountId: project.account("indirect"),
        quantity: 1,
        unitPrice: 200,
        charged: true
      }
    ]
  });
  await seedBatch(project, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: null })
      .where("id", "=", project.companyId)
      .execute()
  );
  const posted = await postings.purchaseInvoice(
    { ctx: { ...project.ctx, db } },
    invoiceId,
    POSTED
  );
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/fixed asset/);
  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", fixedAssetId)
    .executeTakeFirstOrThrow();
  expect(Number(asset.acquisitionCost)).toBe(0);
});

test("a backdated sales invoice cannot bill a service job", async ({
  company
}) => {
  const id = await drafts.salesInvoice(company);
  await seedBatch(company, async (trx) => {
    const job = await trx
      .insertInto("serviceJob")
      .values({
        serviceJobId: "SJ-1",
        status: "In Progress",
        coverage: "Billable",
        billingMethod: "Time and Materials",
        customerId: company.customerId,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("salesInvoiceLine")
      .set({ serviceJobId: job.id })
      .where("invoiceId", "=", id)
      .execute();
  });
  const posted = await postings.salesInvoice(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/a service job/);
  expect(await journalsOf(company)).toEqual([]);
});

test("a backdated memo cannot credit a return order", async ({ company }) => {
  const id = await drafts.memo(company);
  const salesReturnOrderId = `${company.prefix}-return`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesReturnOrder")
      .values({
        id: salesReturnOrderId,
        salesReturnOrderId: "RMA-1",
        customerId: company.customerId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("memo")
      .set({ salesReturnOrderId })
      .where("id", "=", id)
      .execute();
  });
  const posted = await postings.memo(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/return order/);
  expect(await journalsOf(company)).toEqual([]);
});

test("a backdated purchase invoice cannot bill a lease", async ({ db }) => {
  const lease = await createLease(db, { commencementDate: "2026-02-01" });
  await seedBatch(lease, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: null })
      .where("id", "=", lease.companyId)
      .execute()
  );
  unwrap(
    await invokePosting(
      handlesOf(lease.ctx),
      "post-lease",
      { type: "activate", leaseId: lease.leaseId },
      postLeaseAction
    )
  );
  const drafted = unwrap(
    await invokePosting(
      handlesOf(lease.ctx),
      "create-lease-invoices",
      { asOf: "2026-02-28" },
      createLeaseInvoices
    )
  );
  const [invoiceId] = drafted.invoiceIds;
  const posted = await postings.purchaseInvoice(lease, invoiceId!, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/cannot bill a lease/);
  const invoice = await db
    .selectFrom("purchaseInvoice")
    .select("status")
    .where("id", "=", invoiceId!)
    .executeTakeFirstOrThrow();
  expect(invoice.status).toBe("Draft");
});

test("a backdated purchase invoice cannot charge an Expense project", async ({
  db
}) => {
  const project = await createProjectCompany(db, { costTreatment: "Expense" });
  const { locationId } = await project.addStockedItem("filler", {
    quantity: 1,
    unitCost: 1
  });
  const { supplierId } = await project.addPurchaseOrder("late", {
    locationId,
    lines: []
  });
  const { invoiceId } = await project.addPurchaseInvoice("late", {
    supplierId,
    lines: [
      {
        invoiceLineType: "G/L Account",
        accountId: project.account("indirect"),
        quantity: 1,
        unitPrice: 200,
        charged: true
      }
    ]
  });
  await seedBatch(project, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: null })
      .where("id", "=", project.companyId)
      .execute()
  );
  const posted = await postings.purchaseInvoice(
    { ctx: { ...project.ctx, db } },
    invoiceId,
    POSTED
  );
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/a project/);
  const ledger = await db
    .selectFrom("projectLedger")
    .select("id")
    .where("companyId", "=", project.companyId)
    .execute();
  expect(ledger).toEqual([]);
});

test("a backdated sales invoice cannot defer revenue", async ({ company }) => {
  const id = await drafts.salesInvoice(company);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      // Any Liability will do: the post is refused before it writes.
      .set({ deferredRevenueAccount: company.account("payables") })
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("salesInvoiceLine")
      .set({ serviceStartDate: "2026-01-01", serviceEndDate: "2026-03-31" })
      .where("invoiceId", "=", id)
      .execute();
  });
  const posted = await postings.salesInvoice(company, id, POSTED);
  expect(posted.error).toMatchObject({
    status: 400,
    message: expect.stringMatching(/cannot defer revenue/)
  });
  expect(await journalsOf(company)).toEqual([]);
});

test("a backdated memo cannot credit a customer contract", async ({
  company
}) => {
  const id = await drafts.memo(company);
  const customerContractId = `${company.prefix}-contract`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("customerContract")
      .values({
        id: customerContractId,
        customerContractId: "CON-1",
        name: "Support",
        customerId: company.customerId,
        status: "Active",
        closeDate: "2026-01-01",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        billingFrequency: "Month",
        billingAlignment: "Calendar",
        billingTiming: "Arrears",
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("memo")
      .set({ customerContractId })
      .where("id", "=", id)
      .execute();
  });
  const posted = await postings.memo(company, id, POSTED);
  expect(posted.error?.status).toBe(400);
  expect(posted.error?.message).toMatch(/customer contract/);
  expect(await journalsOf(company)).toEqual([]);
});

// The migration this exists for: load today, choose a cutover in the past.
test("a company loads open AR, AP and a partial payment today and enables accounting at an earlier cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const date = company.beforeCutover;
  const invoiceId = await draftServiceInvoice(company, DATES);
  unwrap(await postings.salesInvoice(company, invoiceId, date));
  const purchase = await draftSuppliesInvoice(
    { ...company, account: () => company.account("travel") },
    DATES
  );
  unwrap(await postings.purchaseInvoice(company, purchase, date));
  const paymentId = await pay(company, { id: "pay-1", invoiceId, amount: 40 });
  await seedBatch(company, (trx) =>
    trx
      .updateTable("payment")
      .set({ paymentDate: date, postingDate: date })
      .where("id", "=", paymentId)
      .execute()
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );

  await enable(company, [
    { accountId: company.account("receivables"), debit: 60, credit: 0 },
    { accountId: company.account("bank"), debit: 40, credit: 0 },
    { accountId: company.account("payables"), debit: 0, credit: 60 },
    { accountId: company.account("retained-earnings"), debit: 0, credit: 40 }
  ]);

  // Every load journal is superseded by the one opening journal.
  const statuses = (await journalsOf(company)).map((row) => row.status);
  expect(statuses.filter((status) => status === "Superseded")).toHaveLength(3);
  expect(statuses.filter((status) => status === "Posted")).toHaveLength(1);
  expect(statuses).toHaveLength(4);
  expect([
    await glBalance(company, "receivables"),
    await glBalance(company, "bank"),
    await glBalance(company, "payables"),
    await glBalance(company, "migration-clearing")
  ]).toEqual([60, 40, 60, 0]);
});

// Each post's refusal must come back as the 403 naming the page, not a 500.
test.for([
  {
    table: "salesInvoice",
    page: "invoicing.salesInvoices",
    draft: drafts.salesInvoice,
    post: operations.postSalesInvoice
  },
  {
    table: "purchaseInvoice",
    page: "invoicing.purchaseInvoices",
    draft: drafts.purchaseInvoice,
    post: operations.postPurchaseInvoice
  }
] as const)(
  "a caller without Edit on Journal Entries posts a $table today, and not on a past date",
  async ({ table, page, draft, post }, { company, as }) => {
    const caller = as.apiKey({ [page]: ["view", "update"] });
    const invoiceId = await draft(company);
    const refused = await post(caller, { invoiceId, postingDate: POSTED });
    expect(refused).toBeRefused({
      status: 403,
      reason: {
        code: "needsAccess",
        values: {
          pages: [{ page: "accounting.journalEntries", level: "Edit" }],
          match: "all"
        }
      }
    });
    // The refused post gives the claim back.
    expect((await datesOf(company, table, invoiceId)).status).toBe("Draft");

    const posted = await post(caller, { invoiceId });
    expect(posted).toBeOk();
    expect((await datesOf(company, table, invoiceId)).postingDate).toBe(
      company.today
    );
  }
);

test("each operation passes its posting date to the posting", async ({
  company,
  as
}) => {
  const caller = as.apiKey({
    "accounting.journalEntries": ["update"],
    "invoicing.salesInvoices": "all",
    "invoicing.purchaseInvoices": "all",
    "invoicing.creditMemos": "all"
  });
  const sales = await drafts.salesInvoice(company);
  const purchase = await drafts.purchaseInvoice(company);
  const memo = await drafts.memo(company);
  const results = [
    await operations.postSalesInvoice(caller, {
      invoiceId: sales,
      postingDate: POSTED
    }),
    await operations.postPurchaseInvoice(caller, {
      invoiceId: purchase,
      postingDate: POSTED
    }),
    await operations.postMemo(caller, { memoId: memo, postingDate: POSTED })
  ];
  expect(
    results.map((result) => (result.isErr() ? result.error : null))
  ).toEqual([null, null, null]);
  expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
    POSTED,
    POSTED,
    POSTED
  ]);
});
