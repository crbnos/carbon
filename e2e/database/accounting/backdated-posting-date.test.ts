// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company loads its open items and opening stock on their own dates before
// the accounting cutover.

import {
  getCutoverInventory,
  getCutoverOpenItems,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { parseDate } from "@internationalized/date";
import { sql } from "kysely";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { adjustInventory } from "~/modules/inventory/inventory.server";
import { postInventoryAdjustment } from "~/modules/inventory/inventory.service";
import * as operations from "~/modules/invoicing/invoicing.server";
import {
  postMemo,
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  createUnbookedCompany,
  glBalance,
  pay
} from "../../helpers/accounting-activation";
import {
  type Company,
  seed,
  stampCutover,
  unwrap,
  USER
} from "../../helpers/company";
import {
  draftCreditMemo,
  draftReceiptFromPurchaseOrder,
  draftServiceInvoice,
  draftSuppliesInvoice,
  shipSalesOrder
} from "../../helpers/documents";
import { handlesOf } from "../../helpers/handles";
import { expect, test } from "../../helpers/test";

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
  purchaseInvoice: (f: Company, invoiceId: string, postingDate?: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post" as const, invoiceId, postingDate },
      postPurchaseInvoice
    ),
  memo: (f: Company, memoId: string, postingDate?: string) =>
    invokePosting(
      handlesOf(f.ctx),
      "post-memo",
      { type: "post" as const, memoId, postingDate },
      postMemo
    )
};

const adjust = (
  f: Pick<Company, "ctx" | "partId" | "locationId">,
  adjustmentType: "Positive Adjmt." | "Negative Adjmt." | "Set Quantity",
  postingDate?: string
) =>
  invokePosting(
    handlesOf(f.ctx),
    "post-inventory-adjustment",
    {
      adjustmentType,
      itemId: f.partId,
      locationId: f.locationId,
      quantity: 7,
      postingDate
    },
    postInventoryAdjustment
  );

const drafts = {
  salesInvoice: (f: Company) => draftServiceInvoice(f, DATES),
  purchaseInvoice: (f: Company) => draftSuppliesInvoice(f, DATES),
  memo: (f: Company) => draftCreditMemo(f, DATES.dateIssued)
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

test("a backdated sales invoice posts and is issued on the date, and keeps its due date", async ({
  company
}) => {
  const id = await drafts.salesInvoice(company);
  unwrap(await postings.salesInvoice(company, id, POSTED));

  expect(await datesOf(company, "salesInvoice", id)).toEqual({
    status: "Submitted",
    postingDate: POSTED,
    dateIssued: POSTED,
    dateDue: DATES.dateDue
  });
  expect(await journalsOf(company)).toEqual([
    { status: "Provisional", accountingPeriodId: null, postingDate: POSTED }
  ]);
});

test("a backdated sales invoice with no due date is due Net 30 from the date", async ({
  company
}) => {
  const id = await draftServiceInvoice(company);
  unwrap(await postings.salesInvoice(company, id, POSTED));
  expect((await datesOf(company, "salesInvoice", id)).dateDue).toBe(
    "2026-03-02"
  );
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

test("a backdated positive adjustment dates its stock, its cost layer and its journal", async ({
  company
}) => {
  unwrap(await adjust(company, "Positive Adjmt.", POSTED));

  const postedOn = (table: "itemLedger" | "costLedger") =>
    company.db
      .selectFrom(table)
      .select([
        "quantity",
        sql<string>`"postingDate"::text`.as("postingDate")
      ])
      .where("companyId", "=", company.companyId)
      .execute();
  expect(await postedOn("itemLedger")).toEqual([
    { quantity: 7, postingDate: POSTED }
  ]);
  expect(await postedOn("costLedger")).toEqual([
    { quantity: 7, postingDate: POSTED }
  ]);
  expect(await journalsOf(company)).toEqual([
    { status: "Provisional", accountingPeriodId: null, postingDate: POSTED }
  ]);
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
  unwrap(await adjust(company, "Positive Adjmt.", company.beforeCutover));

  const readAt = async (cutoverDate: string) => {
    const args = { companyId: company.companyId, cutoverDate };
    const openItems = await getCutoverOpenItems(company.db, args);
    const inventory = await getCutoverInventory(company.db, args);
    return {
      openItems: openItems
        .map((item) => [item.openItemType, item.amount])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      stock: inventory.map((row) => row.quantity)
    };
  };
  const counted = await readAt(company.cutoverDate);
  expect(counted.openItems).toEqual(
    expect.arrayContaining([
      ["Receivable", 100],
      ["Payable", 60]
    ])
  );
  expect(counted.openItems).toHaveLength(3);
  expect(counted.stock).toEqual([7]);
  expect(await readAt(company.beforeCutover)).toEqual({
    openItems: [],
    stock: []
  });
});

test("a payment dated after a backdated invoice settles it", async ({
  company
}) => {
  const invoiceId = await drafts.salesInvoice(company);
  unwrap(await postings.salesInvoice(company, invoiceId, POSTED));
  const paymentId = `${company.prefix}-payment`;
  await seed(company, async (trx) => {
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
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      company.today
    ]);
  });

  test(`a ${document} posts on today's date when it is given none`, async ({
    company
  }) => {
    const id = await drafts[document](company);
    unwrap(await postings[document](company, id));
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      company.today
    ]);
  });

  test(`a void of a backdated ${document} takes today's date, whatever it is given`, async ({
    company
  }) => {
    const id = await drafts[document](company);
    unwrap(await postings[document](company, id, POSTED));
    const input = { type: "void" as const, postingDate: POSTED };
    const handles = handlesOf(company.ctx);
    if (document === "salesInvoice") {
      unwrap(
        await invokePosting(
          handles,
          "post-sales-invoice",
          { ...input, invoiceId: id },
          postSalesInvoice
        )
      );
    } else if (document === "purchaseInvoice") {
      unwrap(
        await invokePosting(
          handles,
          "post-purchase-invoice",
          { ...input, invoiceId: id },
          postPurchaseInvoice
        )
      );
    } else {
      unwrap(
        await invokePosting(
          handles,
          "post-memo",
          { ...input, memoId: id },
          postMemo
        )
      );
    }
    expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
      POSTED,
      company.today
    ]);
  });
}

test("a posting date that is not a calendar date is refused", async ({
  company
}) => {
  const id = await drafts.memo(company);
  const posted = await postings.memo(company, id, "2026-02-30");
  expect(posted.error).not.toBeNull();
  expect(await journalsOf(company)).toEqual([]);
});

for (const [name, date, message] of [
  ["after today", 1, /after today/],
  ["before today, once accounting is enabled", -1, /Accounting is enabled/]
] as const) {
  test(`an adjustment cannot post ${name}`, async ({ company }) => {
    if (date < 0) await stampCutover(company);
    const before = await rowCounts(company);
    const posted = await adjust(company, "Positive Adjmt.", day(company, date));
    expect(posted.error?.status).toBe(400);
    expect(posted.error?.message).toMatch(message);
    expect(await rowCounts(company)).toEqual(before);
  });
}

for (const type of ["Negative Adjmt.", "Set Quantity"] as const) {
  test(`a ${type} adjustment cannot take a past date`, async ({ company }) => {
    unwrap(await adjust(company, "Positive Adjmt.", POSTED));
    const before = await rowCounts(company);
    const posted = await adjust(company, type, POSTED);
    expect(posted.error?.status).toBe(400);
    expect(posted.error?.message).toMatch(/Only a positive adjustment/);
    expect(await rowCounts(company)).toEqual(before);
  });
}

test("a backdated sales invoice cannot move stock", async ({ company }) => {
  unwrap(await adjust(company, "Positive Adjmt."));
  const id = await drafts.salesInvoice(company);
  await seed(company, (trx) =>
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
});

test("a backdated sales invoice cannot relieve the cost of a made item", async ({
  company
}) => {
  unwrap(await adjust(company, "Positive Adjmt."));
  const id = await drafts.salesInvoice(company);
  await seed(company, (trx) =>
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
  await seed(company, (trx) =>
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
});

test("a backdated invoice cannot bill an order line", async ({ company }) => {
  unwrap(await adjust(company, "Positive Adjmt."));
  await shipSalesOrder(company);
  const salesLine = await company.db
    .selectFrom("salesOrderLine")
    .select(["id", "salesOrderId"])
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const sales = await drafts.salesInvoice(company);
  await seed(company, (trx) =>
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
  await seed(company, (trx) =>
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
  await seed(company, async (trx) => {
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

test("a backdated memo cannot credit a return order", async ({ company }) => {
  const id = await drafts.memo(company);
  const salesReturnOrderId = `${company.prefix}-return`;
  await seed(company, async (trx) => {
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

// The migration this exists for: load today, choose a cutover in the past.
test("a company loads backdated open items and stock today, and enables accounting at an earlier cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const date = company.beforeCutover;
  const invoiceId = await draftServiceInvoice(company, DATES);
  unwrap(await postings.salesInvoice(company, invoiceId, date));
  unwrap(await adjust(company, "Positive Adjmt.", date));
  const paymentId = await pay(company, { id: "pay-1", invoiceId, amount: 40 });
  await seed(company, (trx) =>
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

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("receivables"), debit: 60, credit: 0 },
      { accountId: company.account("bank"), debit: 40, credit: 0 },
      { accountId: company.account("inventory"), debit: 70, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 0, credit: 170 }
    ]
  });
  await db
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

  // Every load journal is superseded by the one opening journal.
  const statuses = (await journalsOf(company)).map(
    (row) => row.status
  );
  expect(statuses.filter((status) => status === "Superseded")).toHaveLength(3);
  expect(statuses.filter((status) => status === "Posted")).toHaveLength(1);
  expect(statuses).toHaveLength(4);
  expect([
    await glBalance(company, "receivables"),
    await glBalance(company, "bank"),
    await glBalance(company, "inventory"),
    await glBalance(company, "migration-clearing")
  ]).toEqual([60, 40, 70, 0]);
});

test("a caller without Edit on Journal Entries posts today, and not on a past date", async ({
  company,
  as
}) => {
  const caller = as.apiKey({
    "invoicing.salesInvoices": ["view", "update"]
  });
  const invoiceId = await drafts.salesInvoice(company);
  const refused = await operations.postSalesInvoice(caller, {
    invoiceId,
    postingDate: POSTED
  });
  expect(refused.error?.status).toBe(403);
  // The refused post gives the claim back.
  expect((await datesOf(company, "salesInvoice", invoiceId)).status).toBe(
    "Draft"
  );

  const posted = await operations.postSalesInvoice(caller, { invoiceId });
  expect(posted.error).toBeNull();
  expect((await datesOf(company, "salesInvoice", invoiceId)).postingDate).toBe(
    company.today
  );
});

test("each operation passes its posting date to the posting", async ({
  company,
  as
}) => {
  const caller = as.apiKey({
    "accounting.journalEntries": ["update"],
    "invoicing.salesInvoices": "all",
    "invoicing.purchaseInvoices": "all",
    "invoicing.creditMemos": "all",
    "inventory.quantities": "all"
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
    await operations.postMemo(caller, { memoId: memo, postingDate: POSTED }),
    await adjustInventory(caller, {
      adjustmentType: "Positive Adjmt.",
      itemId: company.partId,
      locationId: company.locationId,
      quantity: 7,
      postingDate: POSTED
    })
  ];
  expect(results.map((result) => result.error)).toEqual([null, null, null, null]);
  expect((await journalsOf(company)).map((row) => row.postingDate)).toEqual([
    POSTED,
    POSTED,
    POSTED,
    POSTED
  ]);
});
