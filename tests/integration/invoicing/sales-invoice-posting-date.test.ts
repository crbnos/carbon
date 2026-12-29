// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { parseDate } from "@internationalized/date";
import { keyCaller } from "@tests/helpers/callers";
import {
  type Company,
  stampCutover,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  checkSalesInvoicePostingDate,
  createSalesInvoiceFromSalesOrder,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.server";
import { postSalesInvoice as postInvoiceEngine } from "~/modules/invoicing/invoicing.service";
import { postings } from "~/modules/postings.server";
import { invokePosting } from "~/modules/shared/shared.service";

const issued = "2026-11-30";
const finance = {
  "invoicing.salesInvoices": "all",
  "accounting.journalEntries": ["update"]
} as const;

/** A draft billing a $100 order, dated in the company's November period. */
async function draftOrderInvoice(
  company: Company,
  caller: Company["service"],
  daysDue = 30
) {
  const { companyId, customerId, locationId, prefix } = company;
  const periodId = await stampCutover({
    ...company,
    cutoverDate: "2026-11-01",
    periodEnd: issued,
    fiscalYear: 2026,
    periodNumber: 11
  });
  const salesOrderId = `${prefix}-so`;
  const paymentTermId = `${prefix}-term`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "salesInvoice",
        name: "Sales invoice",
        prefix: "AR-",
        companyId
      })
      .execute();
    await trx
      .insertInto("paymentTerm")
      .values({
        id: paymentTermId,
        name: daysDue === 0 ? "Prepaid" : "Net 30",
        daysDue,
        daysDiscount: 0,
        discountPercentage: 0,
        calculationMethod: "Net",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        status: "To Ship and Invoice",
        customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, locationId, companyId })
      .execute();
    await trx
      .insertInto("salesOrderPayment")
      .values({
        id: salesOrderId,
        invoiceCustomerId: customerId,
        paymentTermId,
        companyId
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 1,
        unitPrice: 100,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId,
        exchangeRate: 1,
        companyId,
        createdBy: USER
      })
      .execute();
  });

  const invoice = unwrap(
    await createSalesInvoiceFromSalesOrder(caller, { salesOrderId })
  );
  const invoiceId = invoice.id!;
  // A stale draft due date must be recomputed, even if the issue date stays put.
  await company.db
    .updateTable("salesInvoice")
    .set({ dateIssued: issued, dateDue: "2026-12-05" })
    .where("id", "=", invoiceId)
    .where("companyId", "=", companyId)
    .execute();
  return { invoiceId, periodId, paymentTermId };
}

function header(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      sql<string>`"postingDate"::text`.as("postingDate"),
      sql<string>`"dateIssued"::text`.as("dateIssued"),
      sql<string>`"dateDue"::text`.as("dateDue")
    ])
    .where("companyId", "=", company.companyId)
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
}

async function footprint(company: Company, invoiceId: string) {
  const { db, companyId } = company;
  const invoice = await db
    .selectFrom("salesInvoice")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  const orderLines = await db
    .selectFrom("salesOrderLine")
    .selectAll()
    .where("companyId", "=", companyId)
    .execute();
  const counts = await Promise.all(
    (
      [
        "journal",
        "journalLine",
        "taxLedger",
        "accountingSyncOperation"
      ] as const
    ).map((table) =>
      db
        .selectFrom(table)
        .select(db.fn.countAll().as("count"))
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow()
    )
  );
  return { invoice, orderLines, counts };
}

test.for([
  { term: "Net 30", daysDue: 30, due: "2026-12-30" },
  { term: "Prepaid", daysDue: 0, due: issued }
])(
  "a $term order invoice keeps its issue date, recomputes its due date and books revenue in that period",
  async ({ daysDue, due }, { company, as }) => {
    const { invoiceId, periodId } = await draftOrderInvoice(
      company,
      as.system(),
      daysDue
    );
    unwrap(
      await postSalesInvoice(as.apiKey(finance), {
        invoiceId,
        postingDate: issued
      })
    );
    expect(await header(company, invoiceId)).toEqual({
      status: "Submitted",
      postingDate: issued,
      dateIssued: issued,
      dateDue: due
    });
    const journals = await company.db
      .selectFrom("journal")
      .select([
        "id",
        "accountingPeriodId",
        "status",
        sql<string>`"postingDate"::text`.as("postingDate")
      ])
      .where("companyId", "=", company.companyId)
      .where("sourceType", "=", "Sales Invoice")
      .execute();
    expect(journals).toEqual([
      {
        id: expect.any(String),
        status: "Posted",
        postingDate: issued,
        accountingPeriodId: periodId
      }
    ]);
    // Amounts are signed in the account's normal direction: AR debit and revenue credit.
    const lines = await company.db
      .selectFrom("journalLine")
      .select(["accountId", sql<number>`amount::float8`.as("amount")])
      .where("companyId", "=", company.companyId)
      .where("journalId", "=", journals[0]!.id)
      .orderBy("accountId")
      .execute();
    expect(lines).toEqual([
      { accountId: company.account("receivables"), amount: 100 },
      { accountId: company.account("sales"), amount: 100 }
    ]);
  }
);

test("a change to the payment term after preview requires confirming the new due date", async ({
  company,
  as
}) => {
  const { invoiceId, paymentTermId } = await draftOrderInvoice(
    company,
    as.system()
  );
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  const preview = unwrap(await checkSalesInvoicePostingDate(caller, input));
  expect(preview).toEqual({ postingDate: issued, dateDue: "2026-12-30" });

  await company.db
    .updateTable("paymentTerm")
    .set({ daysDue: 0 })
    .where("id", "=", paymentTermId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const before = await footprint(company, invoiceId);
  expect(before.invoice.status).toBe("Draft");
  const stale = await postSalesInvoice(caller, {
    ...input,
    expectedDueDate: preview.dateDue
  });
  expect(stale).toBeRefused({
    category: "conflict",
    status: 409,
    message: expect.stringContaining("2026-12-30 to 2026-11-30")
  });
  expect(await footprint(company, invoiceId)).toEqual(before);

  const refreshed = unwrap(await checkSalesInvoicePostingDate(caller, input));
  expect(refreshed).toEqual({ postingDate: issued, dateDue: issued });
  unwrap(
    await postSalesInvoice(caller, {
      ...input,
      expectedDueDate: refreshed.dateDue
    })
  );
  expect(await header(company, invoiceId)).toEqual({
    status: "Submitted",
    dateIssued: issued,
    postingDate: issued,
    dateDue: issued
  });
});

test("a payment term reassigned while posting waits on the invoice invalidates its confirmed due date", async ({
  company,
  as,
  connect
}) => {
  // Removing a prepaid term makes the invoice fall back to Net 30.
  const { invoiceId } = await draftOrderInvoice(company, as.system(), 0);
  const input = { invoiceId, postingDate: issued };
  const preview = unwrap(
    await checkSalesInvoicePostingDate(as.apiKey(finance), input)
  );
  expect(preview.dateDue).toBe(issued);
  const before = await footprint(company, invoiceId);
  const [holder, poster, monitor] = await Promise.all([
    connect(),
    connect(),
    connect()
  ]);
  const [holderPid, posterPid] = await Promise.all([
    backendPid(holder),
    backendPid(poster)
  ]);
  const runPost = () =>
    invokePosting(
      { ...company.ctx, db: poster },
      "post-sales-invoice",
      { type: "post", ...input, expectedDueDate: preview.dateDue },
      postInvoiceEngine
    );
  let posting: ReturnType<typeof runPost> | undefined;
  let finished = false;
  const changedDraft = await holder.transaction().execute(async (trx) => {
    const draft = await trx
      .updateTable("salesInvoice")
      .set({ paymentTermId: null })
      .where("id", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .returningAll()
      .executeTakeFirstOrThrow();
    // The posting initially reads the old committed term. Only the check on
    // the locked invoice inside its write transaction can see the new one.
    posting = runPost().finally(() => {
      finished = true;
    });
    await waitUntilBlocked(monitor, holderPid, posterPid, () => finished);
    return draft;
  });
  expect((await posting!).error).toMatchObject({
    status: 409,
    message: expect.stringContaining("2026-11-30 to 2026-12-30")
  });
  expect(await footprint(company, invoiceId)).toEqual({
    ...before,
    invoice: changedDraft
  });
});

test.for(["explicit today", "omitted date"])(
  "%s posts today without Edit on Journal Entries",
  async (choice, { company, as }) => {
    const { invoiceId } = await draftOrderInvoice(company, as.system(), 0);
    unwrap(
      await postSalesInvoice(as.apiKey({ "invoicing.salesInvoices": "all" }), {
        invoiceId,
        ...(choice === "explicit today" ? { postingDate: company.today } : {})
      })
    );
    expect(await header(company, invoiceId)).toEqual({
      status: "Submitted",
      postingDate: company.today,
      dateIssued: company.today,
      dateDue: company.today
    });
  }
);

test("future dates, dates before cutover, and missing Journal Entries Edit leave the draft and books intact", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftOrderInvoice(company, as.system());
  const before = await footprint(company, invoiceId);
  expect(before.invoice.status).toBe("Draft");
  for (const [postingDate, caller, reason] of [
    [
      parseDate(company.today).add({ days: 1 }).toString(),
      as.apiKey(finance),
      /after today/i
    ],
    ["2026-10-31", as.apiKey(finance), /before the accounting cutover/i],
    [
      issued,
      as.apiKey({ "invoicing.salesInvoices": "all" }),
      /Journal Entries: Update/
    ]
  ] as const) {
    const result = await postSalesInvoice(caller, { invoiceId, postingDate });
    expect(result).toBeRefused({ message: expect.stringMatching(reason) });
    expect(await footprint(company, invoiceId)).toEqual(before);
  }
});

test("a direct invoice posting with a caller client requires that key's Edit on Journal Entries", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftOrderInvoice(company, as.system());
  const client = await keyCaller(
    company,
    Permissions.Invoicing.SalesInvoices.Edit
  );
  const before = await footprint(company, invoiceId);
  const result = await postings["post-sales-invoice"](
    { ...company.ctx, client },
    { invoiceId, postingDate: issued }
  );
  expect(result.error).toMatchObject({
    status: 403,
    message: expect.stringMatching(/Journal Entries: Update/)
  });
  expect(await footprint(company, invoiceId)).toEqual(before);
});

test("the date preview and post refuse a service line with deferred revenue before claiming the draft", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftOrderInvoice(company, as.system());
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoiceLine")
      .set({
        invoiceLineType: "Service",
        itemId: company.serviceId,
        serviceStartDate: "2026-11-01",
        serviceEndDate: "2026-12-31"
      })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const caller = as.apiKey(finance);
  const input = { invoiceId, postingDate: issued };
  const before = await footprint(company, invoiceId);
  expect(await checkSalesInvoicePostingDate(caller, input)).toBeRefused({
    message: expect.stringMatching(/defers revenue/i)
  });
  expect(await postSalesInvoice(caller, input)).toBeRefused({
    message: expect.stringMatching(/defers revenue/i)
  });
  expect(await footprint(company, invoiceId)).toEqual(before);
});

test.for(["Locked", "Closed"] as const)(
  "a period that becomes %s after the preview leaves the draft and books intact",
  async (closeStatus, { company, as }) => {
    const { invoiceId, periodId } = await draftOrderInvoice(
      company,
      as.system()
    );
    const caller = as.apiKey(finance);
    const input = { invoiceId, postingDate: issued };
    expect(
      unwrap(await checkSalesInvoicePostingDate(caller, input)).postingDate
    ).toBe(issued);
    await company.db
      .updateTable("accountingPeriod")
      .set({ closeStatus })
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .execute();
    const before = await footprint(company, invoiceId);
    expect(before.invoice.status).toBe("Draft");
    const result = await postSalesInvoice(caller, input);
    expect(result).toBeRefused({
      message: expect.stringContaining(closeStatus.toLowerCase())
    });
    expect(await footprint(company, invoiceId)).toEqual(before);
  }
);

test("a locked current period refuses an explicit today before claiming the invoice", async ({
  company,
  as
}) => {
  const { invoiceId } = await draftOrderInvoice(company, as.system());
  await seedBatch(company, (trx) =>
    trx
      .insertInto("accountingPeriod")
      .values({
        startDate: company.cutoverDate,
        endDate: company.periodEnd,
        fiscalYear: company.fiscalYear,
        periodNumber: company.periodNumber,
        status: "Inactive",
        closeStatus: "Locked",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const caller = as.apiKey({ "invoicing.salesInvoices": "all" });
  const input = { invoiceId, postingDate: company.today };
  const before = await footprint(company, invoiceId);
  expect(await checkSalesInvoicePostingDate(caller, input)).toBeRefused({
    message: expect.stringMatching(/locked/i)
  });
  expect(await postSalesInvoice(caller, input)).toBeRefused({
    message: expect.stringMatching(/locked/i)
  });
  expect(await footprint(company, invoiceId)).toEqual(before);
});

test("a lock acquired after the engine's date check still prevents the invoice and journal writes", async ({
  company,
  as,
  connect
}) => {
  const { invoiceId, periodId } = await draftOrderInvoice(company, as.system());
  const before = await footprint(company, invoiceId);
  const [holder, poster, monitor] = await Promise.all([
    connect(),
    connect(),
    connect()
  ]);
  const [holderPid, posterPid] = await Promise.all([
    backendPid(holder),
    backendPid(poster)
  ]);
  const runPost = () =>
    invokePosting(
      { ...company.ctx, db: poster },
      "post-sales-invoice",
      { type: "post", invoiceId, postingDate: issued },
      postInvoiceEngine
    );
  let posting: ReturnType<typeof runPost> | undefined;
  let finished = false;
  await holder.transaction().execute(async (trx) => {
    await trx
      .selectFrom("accountingPeriod")
      .select("id")
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    posting = runPost().finally(() => {
      finished = true;
    });
    await waitUntilBlocked(monitor, holderPid, posterPid, () => finished);
    await trx
      .updateTable("accountingPeriod")
      .set({ closeStatus: "Locked" })
      .where("id", "=", periodId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  expect((await posting!).error?.message).toMatch(/locked|closed/i);
  expect(await footprint(company, invoiceId)).toEqual(before);
});
