// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import {
  type Company,
  seed,
  stampCutover,
  unwrap
} from "@tests/helpers/company";
import { draftSuppliesInvoice } from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  checkPurchaseInvoicePostingDate,
  postPurchaseInvoice
} from "~/modules/invoicing/invoicing.server";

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
  seed(company, (trx) =>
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
    expect(result.error?.message).toMatch(reason);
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
    expect((await refuse(caller, input)).error?.message).toMatch(
      /receives or revalues stock posts today/
    );
    expect(await posted(company, invoiceId)).toEqual(before);
  }
});

test("a locked period refuses the date before claiming the draft", async ({
  company,
  as
}) => {
  const { invoiceId, periodId } = await draftExpenseInvoice(company);
  await seed(company, (trx) =>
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
  expect(result.error?.message).toMatch(/is locked/);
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
      reason: expect.stringMatching(/receives or revalues stock/)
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
