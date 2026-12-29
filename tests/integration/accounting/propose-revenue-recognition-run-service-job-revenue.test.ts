// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Service job revenue in the revenue recognition run, against the live
// database: a Billable job's earned-to-date minus what is already accrued
// becomes one Accrual row (Dr Contract Assets / Cr Service Revenue) per run.

import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import {
  type ServiceCompany,
  createServiceCompany
} from "@tests/helpers/service-job";
import { expect, test } from "@tests/helpers/test";
import {
  proposeRevenueRecognitionRun,
  selectDueScheduleRows,
  SERVICE_REVENUE_CONTRACT_ASSETS_MISSING,
  synthesizeServiceJobRevenue
} from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

const PERIOD_END = "2026-10-31";
const CREATED_AT = "2026-10-01T12:00:00Z";

/** The fixture plus Contract Assets and Service Revenue defaults, and a
 *  location for its jobs. */
async function fixture(
  db: Db
): Promise<{ f: ServiceCompany; locationId: string }> {
  const f = await createServiceCompany(db);
  await f.db
    .insertInto("account")
    .values([
      {
        id: f.account("contract-assets"),
        name: "Contract assets",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: f.groupId,
        createdBy: "system"
      },
      {
        id: f.account("service-revenue"),
        name: "Service revenue",
        class: "Revenue",
        incomeBalance: "Income Statement",
        companyGroupId: f.groupId,
        createdBy: "system"
      }
    ])
    .execute();
  await f.db
    .updateTable("accountDefault")
    .set({
      contractAssetAccount: f.account("contract-assets"),
      serviceRevenueAccount: f.account("service-revenue")
    })
    .where("companyId", "=", f.companyId)
    .execute();
  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  return { f, locationId };
}

/** A job created in the run's month: the run skips a job created after its
 *  period end, and the fixture's time entries are dated 2026-10-01. */
async function addJob(
  f: ServiceCompany,
  args: Parameters<ServiceCompany["addJob"]>[0]
) {
  const job = await f.addJob(args);
  await f.db
    .updateTable("serviceJob")
    .set({ createdAt: CREATED_AT })
    .where("id", "=", job.id)
    .execute();
  return job;
}

function synthesize(f: ServiceCompany, periodEnd = PERIOD_END) {
  return f.db.transaction().execute((trx) =>
    synthesizeServiceJobRevenue(trx, {
      companyId: f.companyId,
      periodEnd,
      userId: "system"
    })
  );
}

/** The job's Accrual rows, oldest first. */
async function accruals(f: ServiceCompany, serviceJobId: string) {
  const rows = await f.db
    .selectFrom("revenueRecognitionSchedule")
    .select([
      "amount",
      "status",
      "debitAccountId",
      "creditAccountId",
      "periodStart",
      "periodEnd",
      "scheduledDate"
    ])
    .where("companyId", "=", f.companyId)
    .where("serviceJobId", "=", serviceJobId)
    .where("type", "=", "Accrual")
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

async function amounts(f: ServiceCompany, serviceJobId: string) {
  return (await accruals(f, serviceJobId)).map((row) => row.amount);
}

test("a Time and Materials job accrues its billable hours at the job's rate, and each run catches up the difference", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 3 });
  await synthesize(f);
  expect(await accruals(f, job.id)).toEqual([
    {
      amount: 285,
      status: "Planned",
      debitAccountId: f.account("contract-assets"),
      creditAccountId: f.account("service-revenue"),
      periodStart: "2026-10-01",
      periodEnd: PERIOD_END,
      scheduledDate: PERIOD_END
    }
  ]);

  // The same period again: nothing new.
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285]);

  // One more hour: the next run accrues it.
  await f.addTime(job.id, { hours: 1 });
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285, 95]);

  // A running clock and a non-billable hour earn nothing.
  await f.addTime(job.id, { hours: 1, running: true });
  const unbilled = await f.addTime(job.id, { hours: 1 });
  await f.db
    .updateTable("serviceJobTime")
    .set({ billable: false })
    .where("id", "=", unbilled.id)
    .execute();
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285, 95]);
});

test("a deleted hour reverses its accrual, and billable parts accrue at their price", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 2 });
  const hour = await f.addTime(job.id, { hours: 1 });
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285]);

  await f.db.deleteFrom("serviceJobTime").where("id", "=", hour.id).execute();
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285, -95]);

  await f.db
    .insertInto("serviceJobItem")
    .values([
      {
        serviceJobId: job.id,
        itemId: f.serviceItemId,
        lineType: "Charge",
        quantity: 2,
        unitPrice: 12.5,
        createdAt: CREATED_AT,
        companyId: f.companyId,
        createdBy: "system"
      },
      {
        serviceJobId: job.id,
        itemId: f.serviceItemId,
        lineType: "Charge",
        quantity: 1,
        unitPrice: 40,
        billable: false,
        createdAt: CREATED_AT,
        companyId: f.companyId,
        createdBy: "system"
      }
    ])
    .execute();
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([285, -95, 25]);
});

test("a Fixed Price job accrues by hours over the accepted estimate's labor hours, and all of its price once completed", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const job = await addJob(f, {
    locationId,
    billingMethod: "Fixed Price",
    estimateStatus: "Accepted"
  });
  await f.db
    .updateTable("serviceJob")
    .set({ fixedPrice: 1000 })
    .where("id", "=", job.id)
    .execute();
  await f.db
    .insertInto("serviceJobEstimateLine")
    .values([
      {
        serviceJobId: job.id,
        itemId: null,
        quantity: 10,
        unitPrice: 95,
        companyId: f.companyId,
        createdBy: "system"
      },
      {
        // A part line: not labor hours.
        serviceJobId: job.id,
        itemId: f.serviceItemId,
        quantity: 5,
        unitPrice: 10,
        companyId: f.companyId,
        createdBy: "system"
      }
    ])
    .execute();
  await f.addTime(job.id, { hours: 4 });
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([400]);

  // No labor hours on the estimate: nothing until it completes.
  const unestimated = await addJob(f, {
    locationId,
    billingMethod: "Fixed Price"
  });
  await f.db
    .updateTable("serviceJob")
    .set({ fixedPrice: 600 })
    .where("id", "=", unestimated.id)
    .execute();
  await f.addTime(unestimated.id, { hours: 2 });
  await synthesize(f);
  expect(await amounts(f, unestimated.id)).toEqual([]);

  await f.db
    .updateTable("serviceJob")
    .set({ status: "Completed", completedAt: "2026-10-15T12:00:00Z" })
    .where("id", "in", [job.id, unestimated.id])
    .execute();
  await synthesize(f);
  expect(await amounts(f, job.id)).toEqual([400, 600]);
  expect(await amounts(f, unestimated.id)).toEqual([600]);
});

test("a Warranty job and a job with a posted invoice accrue nothing; a job that leaves Billable reverses its accruals", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const warranty = await addJob(f, {
    locationId,
    coverage: "Warranty",
    laborBillRate: 95
  });
  await f.addTime(warranty.id, { hours: 3 });

  const invoiced = await addJob(f, {
    locationId,
    status: "Invoiced",
    laborBillRate: 95
  });
  await f.addTime(invoiced.id, { hours: 3 });
  const invoiceId = `${f.prefix}-service-invoice`;
  await f.db
    .insertInto("salesInvoice")
    .values({
      id: invoiceId,
      invoiceId: `INV-${f.prefix}`,
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      status: "Submitted",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("serviceJob")
    .set({ salesInvoiceId: invoiceId })
    .where("id", "=", invoiced.id)
    .execute();

  const switched = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(switched.id, { hours: 1 });

  await synthesize(f);
  expect(await amounts(f, warranty.id)).toEqual([]);
  expect(await amounts(f, invoiced.id)).toEqual([]);
  expect(await amounts(f, switched.id)).toEqual([95]);

  await f.db
    .updateTable("serviceJob")
    .set({ coverage: "Warranty" })
    .where("id", "=", switched.id)
    .execute();
  await synthesize(f);
  expect(await amounts(f, switched.id)).toEqual([95, -95]);
});

test("with no Contract Assets default the run refuses, naming it", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  await f.db
    .updateTable("accountDefault")
    .set({ contractAssetAccount: null })
    .where("companyId", "=", f.companyId)
    .execute();
  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 1 });
  await expect(synthesize(f)).rejects.toThrow(
    SERVICE_REVENUE_CONTRACT_ASSETS_MISSING
  );

  // With nothing to accrue it needs no account.
  await f.db
    .deleteFrom("serviceJobTime")
    .where("serviceJobId", "=", job.id)
    .execute();
  await expect(synthesize(f)).resolves.toBeUndefined();
});

test("with no Service Revenue default the accrual credits the sales account", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  await f.db
    .updateTable("accountDefault")
    .set({ serviceRevenueAccount: null })
    .where("companyId", "=", f.companyId)
    .execute();
  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 1 });
  await synthesize(f);
  const [row] = await accruals(f, job.id);
  expect(row?.creditAccountId).toBe(f.account("misc"));
});

test("a later-period posted invoice still preserves prior-period earned revenue in the cutoff proposal", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const unbilled = await addJob(f, { locationId, laborBillRate: 95 });
  const invoicedLater = await addJob(f, {
    locationId,
    status: "Invoiced",
    laborBillRate: 95
  });
  await f.addTime(unbilled.id, { hours: 3 });
  await f.addTime(invoicedLater.id, { hours: 3 });

  const laterInvoiceId = `${f.prefix}-later-invoice`;
  await f.db
    .insertInto("salesInvoice")
    .values({
      id: laterInvoiceId,
      invoiceId: `INV-LATER-${f.prefix}`,
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      status: "Submitted",
      postingDate: "2026-11-02",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .insertInto("salesInvoiceLine")
    .values({
      invoiceId: laterInvoiceId,
      invoiceLineType: "Service",
      description: "Labor",
      quantity: 3,
      unitPrice: 95,
      exchangeRate: 1,
      unitOfMeasureCode: "EA",
      serviceJobId: invoicedLater.id,
      sortOrder: 1,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("serviceJob")
    .set({ salesInvoiceId: laterInvoiceId })
    .where("id", "=", invoicedLater.id)
    .where("companyId", "=", f.companyId)
    .execute();

  await synthesize(f, "2026-10-31");
  expect(await amounts(f, unbilled.id)).toEqual([285]);
  expect(await amounts(f, invoicedLater.id)).toEqual([285]);

  // Re-running October adds no duplicate row.
  await synthesize(f, "2026-10-31");
  expect(await amounts(f, invoicedLater.id)).toEqual([285]);
});

test("future schedule rows are excluded from prior-period totals", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 3 });

  // A future November accrual already exists on the job.
  await f.db
    .insertInto("revenueRecognitionSchedule")
    .values({
      type: "Accrual",
      status: "Planned",
      serviceJobId: job.id,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      scheduledDate: "2026-11-30",
      amount: 190,
      debitAccountId: f.account("contract-assets"),
      creditAccountId: f.account("service-revenue"),
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();

  await synthesize(f, "2026-10-31");
  const octRows = (await accruals(f, job.id)).filter(
    (row) => row.periodEnd === "2026-10-31"
  );
  expect(octRows.map((row) => row.amount)).toEqual([285]);

  // selectDueScheduleRows for October never claims the future November row.
  const due = await f.db
    .transaction()
    .execute((trx) =>
      selectDueScheduleRows(
        trx,
        { companyId: f.companyId, periodEnd: "2026-10-31", userId: "system" },
        "Revenue Recognition"
      )
    );
  expect(due.map((row) => Number(row.amount))).toEqual([285]);
});

test("invoice void effective date controls when unbilled earnings return to accrual", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const voidedInNov = await addJob(f, {
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  const voidedInOct = await addJob(f, {
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f.addTime(voidedInNov.id, { hours: 3 });
  await f.addTime(voidedInOct.id, { hours: 3 });

  await f.db
    .insertInto("account")
    .values({
      id: f.account("accounts-receivable"),
      name: "Accounts receivable",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      companyGroupId: f.groupId,
      createdBy: "system"
    })
    .execute();

  const seedVoidedInvoice = async (args: {
    key: string;
    jobId: string;
    postingDate: string;
    voidDate: string;
  }) => {
    const invoiceId = `${f.prefix}-void-inv-${args.key}`;
    const readable = `INV-V-${args.key}`;
    await f.db
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: readable,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Voided",
        postingDate: args.postingDate,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await f.db
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        description: "Labor",
        quantity: 3,
        unitPrice: 95,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        serviceJobId: args.jobId,
        sortOrder: 1,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    const voidJournal = await f.db
      .insertInto("journal")
      .values({
        journalEntryId: `JE-VOID-${args.key}`,
        description: `VOID Sales Invoice ${readable}`,
        postingDate: args.voidDate,
        sourceType: "Sales Invoice",
        status: "Posted",
        companyId: f.companyId,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("journalLine")
      .values([
        {
          journalId: voidJournal.id,
          accountId: f.account("accounts-receivable"),
          description: "VOID: Accounts Receivable",
          amount: -285,
          documentType: "Invoice",
          documentId: invoiceId,
          journalLineReference: `void-ref-${args.key}`,
          companyId: f.companyId
        },
        {
          journalId: voidJournal.id,
          accountId: f.account("service-revenue"),
          description: "VOID: Service Revenue",
          amount: -285,
          documentType: "Invoice",
          documentId: invoiceId,
          journalLineReference: `void-ref-${args.key}`,
          companyId: f.companyId
        }
      ])
      .execute();
  };

  await seedVoidedInvoice({
    key: "nov",
    jobId: voidedInNov.id,
    postingDate: "2026-10-20",
    voidDate: "2026-11-05"
  });
  await seedVoidedInvoice({
    key: "oct",
    jobId: voidedInOct.id,
    postingDate: "2026-10-20",
    voidDate: "2026-10-25"
  });

  // As of Oct 31: voidedInNov was still billed on Oct 20; voidedInOct was
  // already voided on Oct 25.
  await synthesize(f, "2026-10-31");
  expect(await amounts(f, voidedInNov.id)).toEqual([]);
  expect(await amounts(f, voidedInOct.id)).toEqual([285]);

  // As of Nov 30: the Nov 5 void is effective, so voidedInNov accrues $285.
  await synthesize(f, "2026-11-30");
  expect(await amounts(f, voidedInNov.id)).toEqual([285]);
  expect(await amounts(f, voidedInOct.id)).toEqual([285]);
});

test("partial billing before cutoff accrues only the unbilled remainder and a credit memo does not re-accrue", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const partialJob = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(partialJob.id, { hours: 3 });

  const partialInvoiceId = `${f.prefix}-partial-oct`;
  await f.db
    .insertInto("salesInvoice")
    .values({
      id: partialInvoiceId,
      invoiceId: `INV-PART-${f.prefix}`,
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      status: "Submitted",
      postingDate: "2026-10-20",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .insertInto("salesInvoiceLine")
    .values({
      invoiceId: partialInvoiceId,
      invoiceLineType: "Service",
      description: "Progress billing",
      quantity: 1,
      unitPrice: 100,
      exchangeRate: 1,
      unitOfMeasureCode: "EA",
      serviceJobId: partialJob.id,
      sortOrder: 1,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();

  // Credit memo concession applied against a fully billed job must not
  // fabricate a new Contract Asset.
  const creditedJob = await addJob(f, {
    locationId,
    status: "Invoiced",
    laborBillRate: 95
  });
  await f.addTime(creditedJob.id, { hours: 3 });
  const creditedInvoiceId = `${f.prefix}-credited-oct`;
  await f.db
    .insertInto("salesInvoice")
    .values({
      id: creditedInvoiceId,
      invoiceId: `INV-CRED-${f.prefix}`,
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      status: "Submitted",
      postingDate: "2026-10-20",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .insertInto("salesInvoiceLine")
    .values({
      invoiceId: creditedInvoiceId,
      invoiceLineType: "Service",
      description: "Labor",
      quantity: 3,
      unitPrice: 95,
      exchangeRate: 1,
      unitOfMeasureCode: "EA",
      serviceJobId: creditedJob.id,
      sortOrder: 1,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  const memoId = `${f.prefix}-cm-oct`;
  await f.db
    .insertInto("memo")
    .values({
      id: memoId,
      memoId: `CM-${f.prefix}`,
      direction: "Credit",
      status: "Posted",
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      amount: 85,
      taxAmount: 0,
      memoDate: "2026-10-25",
      postingDate: "2026-10-25",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .insertInto("invoiceSettlement")
    .values({
      memoId,
      targetSalesInvoiceId: creditedInvoiceId,
      appliedAmount: 85,
      sourceAmount: 85,
      appliedDate: "2026-10-25",
      sourceExchangeRate: 1,
      targetExchangeRate: 1,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();

  await synthesize(f, "2026-10-31");
  expect(await amounts(f, partialJob.id)).toEqual([185]);
  expect(await amounts(f, creditedJob.id)).toEqual([]);
});

test("Fixed Price job respects completion date cutoff even when invoiced in a later period", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  const job = await addJob(f, {
    locationId,
    billingMethod: "Fixed Price",
    estimateStatus: "Accepted",
    status: "Invoiced"
  });
  await f.db
    .updateTable("serviceJob")
    .set({
      fixedPrice: 1000,
      completedAt: "2026-11-15T12:00:00Z"
    })
    .where("id", "=", job.id)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .insertInto("serviceJobEstimateLine")
    .values({
      serviceJobId: job.id,
      itemId: null,
      quantity: 10,
      unitPrice: 100,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.addTime(job.id, { hours: 4 });
  const decInvoiceId = `${f.prefix}-fp-dec`;
  await f.db
    .insertInto("salesInvoice")
    .values({
      id: decInvoiceId,
      invoiceId: `INV-FP-${f.prefix}`,
      customerId: f.customerId,
      currencyCode: "USD",
      exchangeRate: 1,
      status: "Submitted",
      postingDate: "2026-12-10",
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .insertInto("salesInvoiceLine")
    .values({
      invoiceId: decInvoiceId,
      invoiceLineType: "Service",
      description: "Fixed price repair",
      quantity: 1,
      unitPrice: 1000,
      exchangeRate: 1,
      unitOfMeasureCode: "EA",
      serviceJobId: job.id,
      sortOrder: 1,
      companyId: f.companyId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("serviceJob")
    .set({ salesInvoiceId: decInvoiceId })
    .where("id", "=", job.id)
    .where("companyId", "=", f.companyId)
    .execute();

  // October: 4/10 hours earned ($400); completion is Nov 15 and invoice is Dec 10.
  await synthesize(f, "2026-10-31");
  expect(await amounts(f, job.id)).toEqual([400]);

  // November: completed on Nov 15 ($1,000 earned), invoice still in Dec -> +$600.
  await synthesize(f, "2026-11-30");
  expect(await amounts(f, job.id)).toEqual([400, 600]);
});

test("a Planned reservation held by one Draft run cannot enter a second active run", async ({
  db
}) => {
  const { f, locationId } = await fixture(db);
  await f.db
    .insertInto("sequence")
    .values({
      table: "revenueRecognitionRun",
      name: "Revenue Recognition Run",
      prefix: "RR-",
      companyId: f.companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();

  const job = await addJob(f, { locationId, laborBillRate: 95 });
  await f.addTime(job.id, { hours: 3 });

  const octRun = await invokePosting(
    handlesOf(f.ctx),
    "propose-revenue-recognition-run",
    { periodEnd: "2026-10-31" },
    proposeRevenueRecognitionRun
  );
  expect(octRun.error).toBeNull();
  expect(octRun.data?.lineCount).toBe(1);

  // While October's Draft holds the Planned $285 reservation, proposing
  // November sees zero new earnings and zero unclaimed rows.
  const novRun = await invokePosting(
    handlesOf(f.ctx),
    "propose-revenue-recognition-run",
    { periodEnd: "2026-11-30" },
    proposeRevenueRecognitionRun
  );
  expect(novRun.error).toBeNull();
  expect(novRun.data).toBeNull();
  expect(await amounts(f, job.id)).toEqual([285]);
});
