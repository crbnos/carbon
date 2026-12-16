// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Sales Detail report over documents posted by the real postings. Each
// case ends with a zero difference: the report's rows are worked out from the
// documents, the tie-out from the journals they posted.

import { type KyselyDatabase, withTransaction } from "@carbon/database/client";
import { type Company, seedBatch, unwrap, USER } from "@tests/helpers/company";
import { draftCreditMemo, stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  monthsBefore,
  openLedger,
  postedOn
} from "@tests/helpers/posting-dates";
import { expect, test } from "@tests/helpers/test";
import type { claims } from "@tests/helpers/test-context";
import type { Insertable } from "kysely";
import {
  getSalesDetail,
  getSalesDetailReport,
  getSalesDetailSummary
} from "~/modules/accounting/accounting.server";
import { reverseJournalEntry } from "~/modules/accounting/accounting.service";
import { salesDetailTies } from "~/modules/accounting/accounting.utils";
import { postShipment } from "~/modules/inventory/inventory.service";
import {
  deleteForceDeleteDocument,
  getForceDeleteDocument,
  postMemo,
  postSalesInvoice,
  reverseDocumentByJournal
} from "~/modules/invoicing/invoicing.service";
import { resolveForceDeleteReversalAccounting } from "~/modules/purchasing/purchasing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

/** The ledger, with an account in the optional defaults these postings use. */
async function openBooks(company: Company) {
  const months = await openLedger(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        (
          [
            ["shipping-revenue", "Revenue"],
            ["deferred-revenue", "Liability"],
            ["tax-payable", "Liability"]
          ] as const
        ).map(([name, accountClass]) => ({
          id: `${company.prefix}-${name}`,
          name,
          class: accountClass,
          incomeBalance:
            accountClass === "Revenue"
              ? ("Income Statement" as const)
              : ("Balance Sheet" as const),
          companyGroupId: company.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        salesShippingRevenueAccount: `${company.prefix}-shipping-revenue`,
        deferredRevenueAccount: `${company.prefix}-deferred-revenue`
      })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return months;
}

async function draftInvoice(
  company: Company,
  key: string,
  lines: Partial<Insertable<KyselyDatabase["salesInvoiceLine"]>>[],
  {
    shippingCost = 0,
    ...invoice
  }: Partial<Insertable<KyselyDatabase["salesInvoice"]>> & {
    shippingCost?: number;
  } = {}
) {
  const id = `${company.prefix}-invoice-${key}`;
  const shared = {
    exchangeRate: invoice.exchangeRate ?? 1,
    companyId: company.companyId,
    createdBy: USER
  };
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id,
        invoiceId: `INV-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        status: "Draft",
        ...invoice,
        ...shared
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id,
        shippingCost,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values(
        lines.map((line, index) => ({
          id: `${id}-${index}`,
          invoiceId: id,
          invoiceLineType: "Service" as const,
          itemId: company.serviceId,
          quantity: 1,
          unitPrice: 100,
          unitOfMeasureCode: "EA",
          sortOrder: index + 1,
          ...line,
          ...shared
        }))
      )
      .execute();
  });
  return id;
}

const postInvoice = (
  company: Company,
  invoiceId: string,
  date: string,
  type: "post" | "void" = "post"
) =>
  postedOn(company, date, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-sales-invoice",
        { type, invoiceId },
        postSalesInvoice
      )
    )
  );

const postMemoOn = (
  company: Company,
  memoId: string,
  date: string,
  type: "post" | "void" = "post"
) =>
  postedOn(company, date, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-memo",
        { type, memoId },
        postMemo
      )
    )
  );

const reporting = { "accounting.reporting": ["view"] } satisfies Parameters<
  typeof claims
>[0];

test("an invoice voided the next month is sales in one month and taken back in the other", async ({
  as,
  company
}) => {
  const { first, second } = await openBooks(company);
  const invoice = await draftInvoice(
    company,
    "1",
    [
      // 2 at 100 less 10 %, with 5 of add-ons and 10 % tax: 180 + 5 + 18.5.
      {
        quantity: 2,
        discountPercent: 0.1,
        addOnCost: 5,
        taxPercent: 0.1,
        description: "Installation"
      },
      { unitPrice: 0, description: "Free of charge" }
    ],
    { shippingCost: 20, customerReference: "PO-77" }
  );
  await postInvoice(company, invoice, first.day(20));
  await postInvoice(company, invoice, second.day(3), "void");

  const read = async (period: { startDate: string; endDate: string }) =>
    unwrap(
      await getSalesDetailReport(as.employee(reporting), {
        startDate: period.startDate,
        endDate: period.endDate
      })
    );

  const posted = await read(first);
  expect(
    posted.rows.map(({ type, postingDate, netSales, addOns, tax }) => ({
      type,
      postingDate,
      netSales,
      addOns,
      tax
    }))
  ).toEqual([
    {
      type: "Invoice",
      postingDate: first.day(20),
      netSales: 180,
      addOns: 5,
      tax: 18.5
    },
    {
      type: "Invoice",
      postingDate: first.day(20),
      netSales: 0,
      addOns: 0,
      tax: 0
    }
  ]);
  expect(posted.totals).toEqual({
    discountAmount: 20,
    netSales: 180,
    addOns: 5,
    freight: 20,
    tax: 18.5,
    total: 223.5
  });
  expect(posted.tieOut).toMatchObject({
    sales: { report: 205, ledger: 205, difference: 0 },
    tax: { report: 18.5, ledger: 18.5, difference: 0 },
    receivable: { report: 223.5, ledger: 223.5, difference: 0 },
    documentCount: 0
  });

  const taken = await read(second);
  expect(
    taken.rows.map((row) => [row.type, row.postingDate, row.total])
  ).toEqual([
    ["Void", second.day(3), -223.5],
    ["Void", second.day(3), 0]
  ]);
  expect(taken.tieOut).toMatchObject({
    receivable: { report: -223.5, ledger: -223.5, difference: 0 }
  });

  const both = await read({
    startDate: first.startDate,
    endDate: second.endDate
  });
  expect(both.totals.total).toBe(0);
  for (const { tieOut } of [posted, taken, both]) {
    expect(
      tieOut && tieOut !== "unavailable" && salesDetailTies(tieOut),
      JSON.stringify(tieOut)
    ).toBe(true);
  }
});

test("a foreign currency invoice is in base currency with its total in its own", async ({
  as,
  company
}) => {
  const { first } = await openBooks(company);
  await company.db
    .insertInto("currency")
    .values({
      code: "EUR",
      decimalPlaces: 2,
      companyGroupId: company.groupId,
      createdBy: USER
    })
    .execute();
  // 0.8 EUR a dollar: 3 at 33.25 is 99.75 USD, 79.80 EUR.
  const invoice = await draftInvoice(
    company,
    "1",
    [{ quantity: 3, unitPrice: 33.25 }],
    { currencyCode: "EUR", exchangeRate: 0.8 }
  );
  await postInvoice(company, invoice, first.day(5));

  const report = unwrap(
    await getSalesDetailReport(as.employee(reporting), first)
  );
  expect(report.rows).toMatchObject([
    {
      currencyCode: "EUR",
      exchangeRate: 0.8,
      total: 99.75,
      documentTotal: 79.8
    }
  ]);
  expect(report.options.currencies).toEqual([{ value: "EUR", label: "EUR" }]);
  expect(report.tieOut).toMatchObject({
    receivable: { report: 99.75, ledger: 99.75, difference: 0 },
    documentCount: 0
  });
});

test("a service invoice with dates is sales of its posting date, with the deferred account tied out", async ({
  as,
  company
}) => {
  const { first, second } = await openBooks(company);
  const invoice = await draftInvoice(company, "1", [
    {
      unitPrice: 1200,
      serviceStartDate: first.startDate,
      serviceEndDate: second.endDate
    }
  ]);
  await postInvoice(company, invoice, first.day(1));

  const { totals, tieOut } = unwrap(
    await getSalesDetailSummary(as.employee(reporting), first)
  );
  expect(totals.netSales).toBe(1200);
  expect(
    tieOut && tieOut !== "unavailable"
      ? tieOut.accounts.find(
          (account) =>
            account.accountId === `${company.prefix}-deferred-revenue`
        )
      : tieOut
  ).toMatchObject({ report: 1200, trialBalance: 1200, difference: 0 });
});

test("a credit memo takes sales back, and its void gives them back", async ({
  as,
  company
}) => {
  const { first, second } = await openBooks(company);
  const invoice = await draftInvoice(company, "1", [{}]);
  await postInvoice(company, invoice, first.day(2));
  const memo = await draftCreditMemo(company, first.day(10));
  await postMemoOn(company, memo, first.day(10));
  await postMemoOn(company, memo, second.day(10), "void");

  const read = async (period: typeof first) =>
    unwrap(await getSalesDetailReport(as.employee(reporting), period));
  const credited = await read(first);
  expect(credited.rows.map((row) => [row.type, row.total])).toEqual([
    ["Invoice", 100],
    ["Credit Memo", -20]
  ]);
  expect(credited.customers).toEqual([
    expect.objectContaining({ documents: 2, netSales: 80, total: 80 })
  ]);
  const given = await read(second);
  expect(given.rows.map((row) => [row.type, row.total])).toEqual([
    ["Void", 20]
  ]);
  for (const { tieOut } of [credited, given]) {
    expect(
      tieOut && tieOut !== "unavailable" && salesDetailTies(tieOut),
      JSON.stringify(tieOut)
    ).toBe(true);
  }
});

/** An order for 10 of the part at 25, shipped 4 and 6 on two days. */
async function shipInTwo(company: Company, days: [string, string]) {
  const salesOrderId = `${company.prefix}-so`;
  const salesOrderLineId = `${company.prefix}-so-line`;
  await stockPart(company, 10);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        id: salesOrderLineId,
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 10,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const numbers: string[] = [];
  for (const [index, quantity] of [4, 6].entries()) {
    const shipment = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "shipmentFromSalesOrder",
        salesOrderId,
        locationId: company.locationId
      })
    );
    await company.db
      .updateTable("shipmentLine")
      .set({ shippedQuantity: quantity })
      .where("shipmentId", "=", shipment.id)
      .where("companyId", "=", company.companyId)
      .execute();
    await postedOn(company, days[index]!, async () =>
      unwrap(
        await invokePosting(
          handlesOf(company.ctx),
          "post-shipment",
          { type: "post", shipmentId: shipment.id },
          postShipment
        )
      )
    );
    const row = await company.db
      .selectFrom("shipment")
      .select("shipmentId")
      .where("id", "=", shipment.id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    numbers.push(row.shipmentId);
  }
  return { salesOrderId, salesOrderLineId, numbers };
}

test("an invoice over two shipments shows the latest that left by its posting date, and every one in the download", async ({
  as,
  company
}) => {
  const { first, second } = await openBooks(company);
  const order = await shipInTwo(company, [first.day(8), second.day(8)]);
  const line = {
    invoiceLineType: "Part" as const,
    itemId: company.partId,
    unitPrice: 25,
    methodType: "Pull from Inventory" as const,
    locationId: company.locationId,
    salesOrderId: order.salesOrderId,
    salesOrderLineId: order.salesOrderLineId
  };
  // The first shipment's 4 in the first month, the rest in the second.
  const partial = await draftInvoice(company, "1", [{ ...line, quantity: 4 }]);
  await postInvoice(company, partial, first.day(9));
  const rest = await draftInvoice(company, "2", [{ ...line, quantity: 6 }]);
  await postInvoice(company, rest, second.day(9));

  const report = unwrap(
    await getSalesDetailReport(as.employee(reporting), {
      startDate: first.startDate,
      endDate: second.endDate
    })
  );
  expect(report.rows).toMatchObject([
    {
      documentNumber: "INV-1",
      salesOrderNumber: "SO-1",
      shipDate: first.day(8),
      shipmentNumber: order.numbers[0],
      shipmentCount: 1,
      netSales: 100
    },
    {
      documentNumber: "INV-2",
      shipDate: second.day(8),
      shipmentNumber: order.numbers[1],
      shipmentCount: 2,
      shipments: `${order.numbers[1]} ${second.day(8)}; ${order.numbers[0]} ${first.day(8)}`,
      netSales: 150
    }
  ]);
  expect(report.options.salesOrders).toEqual([
    { value: order.salesOrderId, label: "SO-1" }
  ]);
  expect(report.tieOut).toMatchObject({ documentCount: 0 });
});

test("a posting on a sales account from another source is named, and is no difference", async ({
  as,
  company
}) => {
  const { first } = await openBooks(company);
  const invoice = await draftInvoice(company, "1", [{}]);
  await postInvoice(company, invoice, first.day(2));
  await seedBatch(company, async (trx) => {
    const journalId = `${company.prefix}-manual`;
    await trx
      .insertInto("journal")
      .values({
        id: journalId,
        journalEntryId: "JE-MANUAL",
        sourceType: "Manual",
        status: "Posted",
        postingDate: first.day(3),
        accountingPeriodId: `${company.prefix}-period`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("journalLine")
      .values(
        (["sales", "receivables"] as const).map((name) => ({
          journalId,
          accountId: company.account(name),
          amount: 7,
          quantity: 1,
          journalLineReference: name,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const { tieOut } = unwrap(
    await getSalesDetailSummary(as.employee(reporting), first)
  );
  expect(
    tieOut && tieOut !== "unavailable"
      ? tieOut.accounts.find(
          (account) => account.accountId === company.account("sales")
        )
      : tieOut
  ).toMatchObject({
    report: 100,
    other: [{ sourceType: "Manual", amount: 7 }],
    trialBalance: 107,
    difference: 0
  });
});

test("an invoice force deleted the next month is a named difference in both", async ({
  as,
  company
}) => {
  const { first, second } = await openBooks(company);
  const invoice = await draftInvoice(company, "1", [{}]);
  await postInvoice(company, invoice, first.day(2));
  const { companyId } = company;
  const document = await getForceDeleteDocument(company.db, {
    companyId,
    documentType: "salesInvoice",
    documentId: invoice
  });
  const reversal = await resolveForceDeleteReversalAccounting(company.db, {
    companyId,
    userId: USER
  });
  await postedOn(company, second.day(5), () =>
    withTransaction(company.db, async (trx) => {
      await reverseDocumentByJournal(trx, {
        companyId,
        userId: USER,
        document: document!,
        reversal
      });
      await deleteForceDeleteDocument(trx, {
        companyId,
        userId: USER,
        document: document!,
        reversal: null,
        reversedByJournal: true
      });
    })
  );

  for (const [month, documentNumber, ledger] of [
    [first, "Sales Invoice INV-1", 100],
    [second, "FORCE DELETE INV-1", -100]
  ] as const) {
    const { tieOut } = unwrap(
      await getSalesDetailSummary(as.employee(reporting), month)
    );
    expect(tieOut).toMatchObject({
      receivable: { report: 0, ledger, difference: -ledger },
      documents: [{ documentNumber, report: 0, ledger }]
    });
  }
});

test("an invoice whose journal is reversed by hand is a difference, until that reversal is reversed", async ({
  as,
  client,
  company
}) => {
  const { first, second } = await openBooks(company);
  const invoice = await draftInvoice(company, "1", [{ taxPercent: 0.1 }]);
  await postInvoice(company, invoice, first.day(2));
  const reverse = async (journalId: string, postingDate: string) => {
    const reversal = await reverseJournalEntry(client, company.db, journalId, {
      postingDate,
      companyId: company.companyId,
      userId: USER
    });
    if (!reversal.data) throw reversal.error;
    return reversal.data.id;
  };
  const read = async (period: { startDate: string; endDate: string }) => {
    const { tieOut } = unwrap(
      await getSalesDetailSummary(as.employee(reporting), {
        startDate: period.startDate,
        endDate: period.endDate
      })
    );
    if (!tieOut || tieOut === "unavailable") throw new Error(String(tieOut));
    return tieOut;
  };
  const posted = await company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Sales Invoice")
    .executeTakeFirstOrThrow();

  const reversal = await reverse(posted.id, second.day(4));
  expect(salesDetailTies(await read(first))).toBe(true);
  const taken = await read(second);
  expect(taken).toMatchObject({
    sales: { report: 0, ledger: -100, difference: 100 },
    tax: { report: 0, ledger: -10, difference: 10 },
    receivable: { report: 0, ledger: -110, difference: 110 },
    documents: [{ documentType: "Invoice", documentId: invoice }]
  });
  expect(salesDetailTies(taken)).toBe(false);

  await reverse(reversal, second.day(5));
  expect(salesDetailTies(await read(second))).toBe(true);
});

test("a document with no journal is named in the tie-out with its whole amount", async ({
  as,
  company
}) => {
  const { first } = await openBooks(company);
  await draftInvoice(company, "1", [{}], {
    status: "Submitted",
    postingDate: first.day(2)
  });
  const { tieOut } = unwrap(
    await getSalesDetailSummary(as.employee(reporting), first)
  );
  expect(tieOut).toMatchObject({
    receivable: { report: 100, ledger: 0, difference: 100 },
    documentCount: 1,
    documents: [{ documentNumber: "INV-1", difference: 100 }]
  });
});

test("the rows, pages, filters and totals are one company's, whoever asks with Reporting", async ({
  as,
  company,
  otherCompany
}) => {
  const { first } = await openBooks(company);
  for (const key of ["1", "2", "3"]) {
    const invoice = await draftInvoice(company, key, [
      { unitPrice: Number(key) * 100 }
    ]);
    await postInvoice(company, invoice, first.day(Number(key)));
  }
  await openBooks(otherCompany);
  const foreign = await draftInvoice(otherCompany, "9", [{}]);
  await postInvoice(otherCompany, foreign, first.day(2));

  const page = unwrap(
    await getSalesDetail(as.apiKey(reporting), {
      startDate: first.startDate,
      endDate: first.endDate,
      sorts: [{ sortBy: "total", sortAsc: false }],
      limit: 1,
      offset: 1
    })
  );
  expect(page.count).toBe(3);
  expect(page.rows.map((row) => row.documentNumber)).toEqual(["INV-2"]);

  // The page, the published read and the summary agree for one filter.
  const query = {
    startDate: first.startDate,
    endDate: first.endDate,
    filters: [{ column: "total", operator: "gte", value: "200" }]
  };
  const rows = unwrap(await getSalesDetail(as.apiKey(reporting), query));
  const summary = unwrap(
    await getSalesDetailSummary(as.apiKey(reporting), query)
  );
  const onPage = unwrap(
    await getSalesDetailReport(as.employee(reporting), query)
  );
  expect(rows.rows).toEqual(onPage.rows);
  expect(summary.totals).toEqual(onPage.totals);
  expect(summary.totals.total).toBe(500);

  const denied = await getSalesDetail(
    as.employee({ "sales.salesOrders": "all" }),
    query
  );
  expect(denied.isErr() && denied.error.category).toBe("forbidden");
  const unknown = await getSalesDetail(as.employee(reporting), {
    ...query,
    filters: [{ column: "companyId", operator: "eq", value: "x" }]
  });
  expect(unknown.isErr() && unknown.error.message).toBe(
    "Cannot filter by companyId"
  );
  const reversed = await getSalesDetail(as.employee(reporting), {
    startDate: first.endDate,
    endDate: first.startDate
  });
  expect(reversed.isErr() && reversed.error.message).toBe(
    "The period ends before it starts"
  );
});

for (const page of ["accounting.paymentTerms", "parts.parts"] as const) {
  test(`the report is refused to a caller who holds ${page} and not Reporting`, async ({
    as,
    company
  }) => {
    const { first } = monthsBefore(company);
    const period = { startDate: first.startDate, endDate: first.endDate };
    for (const caller of [
      as.employee({ [page]: ["view"] }),
      as.apiKey({ [page]: ["view"] })
    ]) {
      for (const read of [
        getSalesDetail,
        getSalesDetailSummary,
        getSalesDetailReport
      ]) {
        const denied = await read(caller, period);
        expect(denied.isErr() && denied.error.category).toBe("forbidden");
      }
    }
  });
}

test("a filter's value keeps its name in a period that has no row for it", async ({
  as,
  company,
  otherCompany
}) => {
  const { first } = await openBooks(company);
  const report = unwrap(
    await getSalesDetailReport(as.employee(reporting), {
      ...first,
      filters: [
        {
          column: "customerId",
          operator: "in",
          value: `${company.customerId},${otherCompany.customerId}`
        }
      ]
    })
  );
  expect(report.count).toBe(0);
  // Another company's customer stays unnamed.
  expect(report.options.customers).toEqual([
    { value: company.customerId, label: `${company.prefix} customer` }
  ]);
});

test("the report stands on its documents before accounting is set up, with no tie-out", async ({
  as,
  company
}) => {
  const { first } = monthsBefore(company);
  const invoice = await draftInvoice(company, "1", [{}]);
  await postInvoice(company, invoice, first.day(2));
  const report = unwrap(
    await getSalesDetailReport(as.employee(reporting), first)
  );
  expect(report.totals.total).toBe(100);
  expect(report.tieOut).toBeNull();
});
