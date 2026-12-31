// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A revenue recognition run from Draft to books and back: it moves deferred
// revenue to sales, each month in its own period.

import { getCompanyTimeZone } from "@carbon/database";
import { datetime } from "@carbon/utils/datetime";
import { endOfMonth, startOfMonth } from "@internationalized/date";
import { seed, seedBatch, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createBillingCompany } from "@tests/helpers/project-billing";
import { backendPid } from "@tests/helpers/row-lock-race";
import { createServiceCompany } from "@tests/helpers/service-job";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import {
  createRevenueRecognitionRun,
  postRevenueRecognitionRun,
  recalculateRevenueRecognitionRun,
  reverseRevenueRecognitionRun
} from "~/modules/accounting/accounting.server";
import {
  postMemo,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { createServiceInvoice } from "~/modules/service/service.service";
import {
  invokePosting,
  lockContractPositions
} from "~/modules/shared/shared.service";

type Client = Parameters<typeof operationContext>[1];

/** A posted invoice whose revenue is deferred: 100 a month is due in
 *  September and 50 in October 2026. */
async function deferRevenue(db: Db, client: Client) {
  const company = await createBillingCompany(db);
  const { companyId, customerId, itemId, account, userId } = company;
  const { groupId } = company.service.company;
  const invoiceId = `${companyId}-invoice`;
  const invoiceLineId = `${companyId}-invoice-line`;
  const row = (month: string, lastDay: string, amount: number) => ({
    id: `${companyId}-${month}`,
    type: "Deferral" as const,
    salesInvoiceLineId: invoiceLineId,
    periodStart: `${month}-01`,
    periodEnd: `${month}-${lastDay}`,
    scheduledDate: `${month}-${lastDay}`,
    amount,
    debitAccountId: account("deferred"),
    creditAccountId: account("sales"),
    companyId,
    createdBy: userId
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("accountingPeriod")
      .values(
        (
          [
            ["2026-09-01", "2026-09-30", 9, "Inactive"],
            ["2026-10-01", "2026-10-31", 10, "Active"]
          ] as const
        ).map(([startDate, endDate, periodNumber, status]) => ({
          startDate,
          endDate,
          fiscalYear: 2026,
          periodNumber,
          status,
          closeStatus: "Open" as const,
          companyId,
          createdBy: userId
        }))
      )
      .execute();
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-1",
        customerId,
        currencyCode: "USD",
        status: "Submitted",
        companyId,
        createdBy: userId
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        id: invoiceLineId,
        invoiceId,
        invoiceLineType: "Service",
        itemId,
        quantity: 1,
        unitPrice: 150,
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: userId
      })
      .execute();
    await trx
      .insertInto("revenueRecognitionSchedule")
      .values([row("2026-09", "30", 100), row("2026-10", "31", 50)])
      .execute();
  });

  return {
    ...company,
    ctx: operationContext({ db, companyId, groupId }, client, userId),
    /** Sets October's deferral, which a Draft run holds as it was. */
    setOctober: (amount: number) =>
      db
        .updateTable("revenueRecognitionSchedule")
        .set({ amount })
        .where("id", "=", `${companyId}-2026-10`)
        .where("companyId", "=", companyId)
        .execute(),
    run: (id: string) =>
      db
        .selectFrom("revenueRecognitionRun")
        .select("status")
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow(),
    /** Each schedule row, and the date and period of the journal it names. */
    schedule: async () => {
      const rows = await db
        .selectFrom("revenueRecognitionSchedule as row")
        .leftJoin("journal", "journal.id", "row.journalId")
        .leftJoin("accountingPeriod as period", (join) =>
          join
            .onRef("period.id", "=", "journal.accountingPeriodId")
            .onRef("period.companyId", "=", "journal.companyId")
        )
        .select([
          "row.scheduledDate",
          "row.status",
          "journal.postingDate",
          "period.endDate"
        ])
        .where("row.companyId", "=", companyId)
        .orderBy("row.scheduledDate")
        .execute();
      return rows.map((r) => [
        r.scheduledDate,
        r.status,
        r.postingDate,
        r.endDate
      ]);
    },
    /** What the books hold, per account in its natural balance, by period. */
    books: async () => {
      const lines = await db
        .selectFrom("journalLine as line")
        .innerJoin("journal", "journal.id", "line.journalId")
        .innerJoin("accountingPeriod as period", (join) =>
          join
            .onRef("period.id", "=", "journal.accountingPeriodId")
            .onRef("period.companyId", "=", "journal.companyId")
        )
        .select(["period.endDate", "line.accountId", "line.amount"])
        .where("line.companyId", "=", companyId)
        .where("journal.status", "in", ["Posted", "Reversed"])
        .execute();
      const books: Record<string, Record<string, number>> = {};
      for (const { endDate, accountId, amount } of lines) {
        const name = accountId === account("sales") ? "sales" : "deferred";
        const period = (books[endDate] ??= {});
        period[name] = (period[name] ?? 0) + Number(amount);
      }
      return books;
    }
  };
}

const SEPTEMBER = "2026-09-30";
const OCTOBER = "2026-10-31";
const POSTED = {
  [SEPTEMBER]: { deferred: -100, sales: 100 },
  [OCTOBER]: { deferred: -50, sales: 50 }
};
const POSTED_ROWS = [
  [SEPTEMBER, "Posted", SEPTEMBER, SEPTEMBER],
  [OCTOBER, "Posted", OCTOBER, OCTOBER]
];
const PLANNED_ROWS = [
  [SEPTEMBER, "Planned", null, null],
  [OCTOBER, "Planned", null, null]
];

test("a run two months behind recognizes each month in its own period, and is reversed and posted again", async ({
  db,
  client
}) => {
  const f = await deferRevenue(db, client);
  const { id } = unwrap(
    await createRevenueRecognitionRun(f.ctx, {
      type: "Revenue Recognition",
      periodEnd: "2026-10-12"
    })
  );
  expect(await f.run(id)).toEqual({ status: "Draft" });
  expect(await f.schedule()).toEqual(PLANNED_ROWS);
  expect(await f.books()).toEqual({});

  unwrap(await postRevenueRecognitionRun(f.ctx, { runId: id }));

  expect(await f.run(id)).toEqual({ status: "Posted" });
  expect(await f.schedule()).toEqual(POSTED_ROWS);
  expect(await f.books()).toEqual(POSTED);

  expect(
    unwrap(await reverseRevenueRecognitionRun(f.ctx, { runId: id }))
  ).toMatchObject({ id, deleted: false });

  expect(await f.run(id)).toEqual({ status: "Draft" });
  expect(await f.schedule()).toEqual(PLANNED_ROWS);
  expect(await f.books()).toEqual({
    [SEPTEMBER]: { deferred: 0, sales: 0 },
    [OCTOBER]: { deferred: 0, sales: 0 }
  });

  unwrap(await postRevenueRecognitionRun(f.ctx, { runId: id }));
  expect(await f.schedule()).toEqual(POSTED_ROWS);
  expect(await f.books()).toEqual(POSTED);
});

test("a Draft whose schedule changed is refused until it is recalculated", async ({
  db,
  client
}) => {
  const f = await deferRevenue(db, client);
  const { id } = unwrap(
    await createRevenueRecognitionRun(f.ctx, {
      type: "Revenue Recognition",
      periodEnd: OCTOBER
    })
  );
  await f.setOctober(70);

  const stale = await postRevenueRecognitionRun(f.ctx, { runId: id });
  expect(stale).toBeRefused({ category: "conflict" });
  expect(await f.books()).toEqual({});

  expect(
    unwrap(await recalculateRevenueRecognitionRun(f.ctx, { runId: id }))
  ).toMatchObject({ lineCount: 2, changed: true, deleted: false });
  unwrap(await postRevenueRecognitionRun(f.ctx, { runId: id }));
  expect(await f.books()).toEqual({
    ...POSTED,
    [OCTOBER]: { deferred: -70, sales: 70 }
  });
});

test("a run posts once, and only a posted run is reversed", async ({
  db,
  client
}) => {
  const f = await deferRevenue(db, client);
  const { id } = unwrap(
    await createRevenueRecognitionRun(f.ctx, {
      type: "Revenue Recognition",
      periodEnd: OCTOBER
    })
  );

  const draft = await reverseRevenueRecognitionRun(f.ctx, { runId: id });
  expect(draft).toBeRefused({ category: "rule" });

  unwrap(await postRevenueRecognitionRun(f.ctx, { runId: id }));
  const again = await postRevenueRecognitionRun(f.ctx, { runId: id });
  expect(again).toBeRefused({ category: "conflict" });
  expect(await f.books()).toEqual(POSTED);
});

/**
 * A service-job company with three explicit monthly accounting periods
 * (`priorMonth`, `middleMonth`, `currentMonth` derived from the company's
 * today), accounts for AR / Contract Assets / Sales / Service Revenue /
 * Sales Returns, and helpers to invoice, credit, recognize, void and inspect
 * posted period balances.
 */
async function serviceRecognitionFixture(db: Db, client: Client) {
  const f = await createServiceCompany(db);
  const todayDate = datetime.today(await getCompanyTimeZone(db, f.companyId));
  const currentStart = startOfMonth(todayDate);
  const middleStart = currentStart.subtract({ months: 1 });
  const priorStart = currentStart.subtract({ months: 2 });

  const priorMonth = {
    start: priorStart.toString(),
    end: endOfMonth(priorStart).toString(),
    fiscalYear: priorStart.year,
    periodNumber: priorStart.month
  };
  const middleMonth = {
    start: middleStart.toString(),
    end: endOfMonth(middleStart).toString(),
    fiscalYear: middleStart.year,
    periodNumber: middleStart.month
  };
  const currentMonth = {
    start: currentStart.toString(),
    end: endOfMonth(currentStart).toString(),
    fiscalYear: currentStart.year,
    periodNumber: currentStart.month
  };
  const today = todayDate.toString();

  const periodIds = new Map<string, string>();
  await seedBatch(f, async (trx) => {
    await trx
      .deleteFrom("accountingPeriod")
      .where("companyId", "=", f.companyId)
      .execute();
    const insertedPeriods = await trx
      .insertInto("accountingPeriod")
      .values(
        [
          { ...priorMonth, status: "Inactive" as const },
          { ...middleMonth, status: "Inactive" as const },
          { ...currentMonth, status: "Active" as const }
        ].map((p) => ({
          startDate: p.start,
          endDate: p.end,
          fiscalYear: p.fiscalYear,
          periodNumber: p.periodNumber,
          status: p.status,
          closeStatus: "Open" as const,
          companyId: f.companyId,
          createdBy: PROJECT_TEST_USER
        }))
      )
      .returning(["id", sql<string>`"endDate"::text`.as("endDate")])
      .execute();
    for (const p of insertedPeriods) periodIds.set(p.endDate, p.id);

    await trx
      .insertInto("account")
      .values(
        (
          [
            ["receivables", "Accounts receivable", "Asset"],
            ["contract-asset", "Contract assets", "Asset"],
            ["sales", "Sales", "Revenue"],
            ["service-revenue", "Service revenue", "Revenue"],
            ["sales-returns", "Sales returns", "Revenue"]
          ] as const
        ).map(([key, name, accountClass]) => ({
          id: f.account(key),
          name,
          class: accountClass,
          incomeBalance:
            accountClass === "Asset"
              ? ("Balance Sheet" as const)
              : ("Income Statement" as const),
          companyGroupId: f.groupId,
          createdBy: PROJECT_TEST_USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        receivablesAccount: f.account("receivables"),
        salesAccount: f.account("sales"),
        salesReturnsAccount: f.account("sales-returns"),
        salesDiscountAccount: f.account("sales-returns"),
        contractAssetAccount: f.account("contract-asset"),
        serviceRevenueAccount: f.account("service-revenue")
      })
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("sequence")
      .values([
        {
          table: "salesInvoice",
          name: "Sales Invoice",
          prefix: "INV-",
          companyId: f.companyId
        },
        {
          table: "revenueRecognitionRun",
          name: "Revenue Recognition Run",
          prefix: "RR-",
          companyId: f.companyId
        }
      ])
      .onConflict((oc) => oc.doNothing())
      .execute();
  });

  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const opCtx = operationContext(
    { db, companyId: f.companyId, groupId: f.groupId },
    client,
    PROJECT_TEST_USER
  );

  const accountName = new Map<string, string>([
    [f.account("receivables"), "ar"],
    [f.account("contract-asset"), "contractAsset"],
    [f.account("service-revenue"), "serviceRevenue"],
    [f.account("sales"), "sales"],
    [f.account("sales-returns"), "salesReturns"]
  ]);

  const addDatedTime = (
    serviceJobId: string,
    hours: number,
    entryDate: string
  ) =>
    db
      .insertInto("serviceJobTime")
      .values({
        serviceJobId,
        employeeId: PROJECT_TEST_USER,
        entryDate,
        hours,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();

  const postInvoice = (
    invoiceId: string,
    type: "post" | "void",
    conn: Db = db
  ) =>
    invokePosting(
      handlesOf({
        db: conn,
        companyId: f.companyId,
        userId: PROJECT_TEST_USER
      }),
      "post-sales-invoice",
      { type, invoiceId },
      postSalesInvoice
    );

  const invoiceAndPost = async (serviceJobId: string, discountPercent = 0) => {
    const created = await invokePosting(
      handlesOf(f.ctx),
      "create-service-invoice",
      { serviceJobId },
      createServiceInvoice
    );
    expect(created.error).toBeNull();
    const invoiceId = created.data!.salesInvoiceId;
    if (discountPercent) {
      await db
        .updateTable("salesInvoiceLine")
        .set({ discountPercent })
        .where("companyId", "=", f.companyId)
        .where("invoiceId", "=", invoiceId)
        .where("serviceJobId", "=", serviceJobId)
        .executeTakeFirstOrThrow();
      await db
        .updateTable("salesInvoice")
        .set({
          totalDiscount: sql<number>`subtotal * ${discountPercent}`,
          totalAmount: sql<number>`subtotal * (1 - ${discountPercent}::numeric)`
        })
        .where("companyId", "=", f.companyId)
        .where("id", "=", invoiceId)
        .where("status", "=", "Draft")
        .executeTakeFirstOrThrow();
    }
    const posted = await postInvoice(invoiceId, "post");
    expect(posted.error).toBeNull();
    const lines = await db
      .selectFrom("salesInvoiceLine")
      .select(["id"])
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .orderBy("sortOrder")
      .orderBy("id")
      .execute();
    return {
      invoiceId,
      readableId: created.data!.invoiceId,
      firstLineId: lines[0]!.id
    };
  };

  const draftAndPostPartialInvoice = async (args: {
    key: string;
    serviceJobId: string;
    amount: number;
    discountPercent?: number;
  }) => {
    const invoiceId = `${f.prefix}-partial-${args.key}`;
    const lineId = `${f.prefix}-partial-line-${args.key}`;
    const opportunity = await db
      .insertInto("opportunity")
      .values({ companyId: f.companyId, customerId: f.customerId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: `INV-P-${args.key}`,
        status: "Draft",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        subtotal: args.amount,
        totalDiscount: args.amount * (args.discountPercent ?? 0),
        totalAmount: args.amount * (1 - (args.discountPercent ?? 0)),
        opportunityId: opportunity.id,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await db
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await db
      .insertInto("salesInvoiceLine")
      .values({
        id: lineId,
        invoiceId,
        invoiceLineType: "Service",
        description: `Partial ${args.key}`,
        quantity: 1,
        unitPrice: args.amount,
        discountPercent: args.discountPercent ?? 0,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        serviceJobId: args.serviceJobId,
        sortOrder: 1,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    const posted = await postInvoice(invoiceId, "post");
    expect(posted.error).toBeNull();
    return { invoiceId, lineId };
  };

  const postCreditMemoOnInvoice = async (args: {
    key: string;
    invoiceId: string;
    amount: number;
  }) => {
    const memoId = `${f.prefix}-cm-${args.key}`;
    await db
      .insertInto("memo")
      .values({
        id: memoId,
        memoId: `CM-${args.key}`,
        direction: "Credit",
        status: "Draft",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        amount: args.amount,
        taxAmount: 0,
        memoDate: today,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await db
      .insertInto("invoiceSettlement")
      .values({
        memoId,
        targetSalesInvoiceId: args.invoiceId,
        appliedAmount: args.amount,
        sourceAmount: args.amount,
        appliedDate: today,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    const posted = await invokePosting(
      handlesOf(f.ctx),
      "post-memo",
      { type: "post", memoId },
      postMemo
    );
    expect(posted.error).toBeNull();
    return memoId;
  };

  const balancesByPeriod = async () => {
    const lines = await db
      .selectFrom("journalLine as jl")
      .innerJoin("journal as j", (join) =>
        join
          .onRef("j.id", "=", "jl.journalId")
          .onRef("j.companyId", "=", "jl.companyId")
      )
      .innerJoin("accountingPeriod as p", (join) =>
        join
          .onRef("p.id", "=", "j.accountingPeriodId")
          .onRef("p.companyId", "=", "j.companyId")
      )
      .select([
        sql<string>`p."endDate"::text`.as("periodEnd"),
        "jl.accountId",
        "jl.amount"
      ])
      .where("jl.companyId", "=", f.companyId)
      .where("j.status", "in", ["Posted", "Reversed"])
      .execute();
    const byPeriod: Record<string, Record<string, number>> = {};
    const cumulative: Record<string, number> = {};
    for (const line of lines) {
      const key = line.accountId ? accountName.get(line.accountId) : undefined;
      if (!key) continue;
      const period = (byPeriod[line.periodEnd] ??= {});
      period[key] = Number(
        ((period[key] ?? 0) + Number(line.amount)).toFixed(2)
      );
      cumulative[key] = Number(
        ((cumulative[key] ?? 0) + Number(line.amount)).toFixed(2)
      );
    }
    return { byPeriod, cumulative };
  };

  return {
    ...f,
    opCtx,
    locationId,
    today,
    priorMonth,
    middleMonth,
    currentMonth,
    periodIds,
    addDatedTime,
    postInvoice,
    invoiceAndPost,
    draftAndPostPartialInvoice,
    postCreditMemoOnInvoice,
    balancesByPeriod
  };
}

test("service job recognition and later-period invoicing yield identical posted period balances in every order, and reruns are idempotent", async ({
  db,
  client
}) => {
  const setupOrder = async (
    order: "accrual-first" | "invoice-first" | "proposal-then-invoice"
  ) => {
    const f = await serviceRecognitionFixture(db, client);
    const job = await f.addJob({
      locationId: f.locationId,
      status: "Completed",
      laborBillRate: 95
    });
    await f.addDatedTime(job.id, 3, f.priorMonth.start);

    let invoiceId: string;
    let firstLineId: string;
    let invoiceJournalIdBefore: string | null = null;
    let invoiceJournalLinesBefore: {
      accountId: string | null;
      amount: number;
    }[] = [];

    if (order === "accrual-first") {
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
      ({ invoiceId, firstLineId } = await f.invoiceAndPost(job.id));
    } else if (order === "invoice-first") {
      ({ invoiceId, firstLineId } = await f.invoiceAndPost(job.id));
      const invJournal = await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("sourceType", "=", "Sales Invoice")
        .executeTakeFirstOrThrow();
      invoiceJournalIdBefore = invJournal.id;
      invoiceJournalLinesBefore = (
        await db
          .selectFrom("journalLine")
          .select(["accountId", "amount"])
          .where("journalId", "=", invJournal.id)
          .where("companyId", "=", f.companyId)
          .orderBy("accountId")
          .execute()
      ).map((l) => ({ accountId: l.accountId, amount: Number(l.amount) }));

      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    } else {
      // Proposal-then-invoice: Draft run created first, invoice posts before
      // run posts (Contract Asset stays $0 while Draft), then run posts.
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      ({ invoiceId, firstLineId } = await f.invoiceAndPost(job.id));
      const beforePost = await f.balancesByPeriod();
      expect(beforePost.cumulative.contractAsset ?? 0).toBe(0);
      expect(beforePost.cumulative.serviceRevenue).toBe(285);

      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    }

    // Verify original invoice journal was never mutated in invoice-first order.
    if (invoiceJournalIdBefore) {
      const afterLines = (
        await db
          .selectFrom("journalLine")
          .select(["accountId", "amount"])
          .where("journalId", "=", invoiceJournalIdBefore)
          .where("companyId", "=", f.companyId)
          .orderBy("accountId")
          .execute()
      ).map((l) => ({ accountId: l.accountId, amount: Number(l.amount) }));
      expect(afterLines).toEqual(invoiceJournalLinesBefore);
    }

    // Schedule row is Posted and linked to the invoice's first line.
    const schedule = await db
      .selectFrom("revenueRecognitionSchedule")
      .select(["status", "amount", "billedBySalesInvoiceLineId"])
      .where("companyId", "=", f.companyId)
      .where("serviceJobId", "=", job.id)
      .execute();
    expect(schedule).toEqual([
      {
        status: "Posted",
        amount: 285,
        billedBySalesInvoiceLineId: firstLineId
      }
    ]);

    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 285,
      serviceRevenue: 285
    });
    expect(balances.byPeriod[f.currentMonth.end]).toEqual({
      ar: 285,
      contractAsset: -285,
      ...(balances.byPeriod[f.currentMonth.end]?.serviceRevenue !== undefined
        ? { serviceRevenue: 0 }
        : {})
    });
    expect(balances.cumulative).toEqual({
      ar: 285,
      contractAsset: 0,
      serviceRevenue: 285
    });

    // Idempotent reruns for both prior and current periods add no journal.
    const journalCountBefore = Number(
      (
        await db
          .selectFrom("journal")
          .select((eb) => eb.fn.countAll<number>().as("n"))
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).n
    );
    const rerunPrior = await createRevenueRecognitionRun(f.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f.priorMonth.end
    });
    expect(rerunPrior).toBeRefused({ category: "rule" });
    const rerunCurrent = await createRevenueRecognitionRun(f.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f.currentMonth.end
    });
    expect(rerunCurrent).toBeRefused({ category: "rule" });
    const journalCountAfter = Number(
      (
        await db
          .selectFrom("journal")
          .select((eb) => eb.fn.countAll<number>().as("n"))
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).n
    );
    expect(journalCountAfter).toBe(journalCountBefore);
    return { invoiceId, balances };
  };

  await setupOrder("accrual-first");
  await setupOrder("invoice-first");
  await setupOrder("proposal-then-invoice");
});

test.for(["accrual-first", "invoice-first"])(
  "a discounted final service invoice closes the job until voided in %s order",
  async (order, { db, client }) => {
    const f = await serviceRecognitionFixture(db, client);
    const job = await f.addJob({
      locationId: f.locationId,
      status: "Completed",
      laborBillRate: 100
    });
    await f.addDatedTime(job.id, 3, f.priorMonth.start);
    const propose = (periodEnd: string) =>
      createRevenueRecognitionRun(f.opCtx, {
        type: "Revenue Recognition",
        periodEnd
      });
    const recognize = async () => {
      const run = unwrap(await propose(f.priorMonth.end));
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    };
    // Three $100 hours less a 20% final discount leave $240 due and no unbilled work.
    if (order === "accrual-first") await recognize();
    const { invoiceId } = await f.invoiceAndPost(job.id, 0.2);
    if (order === "invoice-first") await recognize();
    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 300,
      serviceRevenue: 300
    });
    expect(balances.cumulative).toEqual({
      ar: 240,
      contractAsset: 0,
      serviceRevenue: 240
    });
    expect(await propose(f.currentMonth.end)).toBeRefused({ category: "rule" });
    expect((await f.postInvoice(invoiceId, "void")).error).toBeNull();
    expect((await f.balancesByPeriod()).cumulative).toEqual({
      ar: 0,
      contractAsset: 300,
      serviceRevenue: 300
    });
    expect(await propose(f.currentMonth.end)).toBeRefused({ category: "rule" });
  }
);

test("a sales invoice editor can insert a draft line but cannot mark a service bill final or partial", async ({
  db,
  client
}) => {
  const f = await serviceRecognitionFixture(db, client);
  const job = await f.addJob({
    locationId: f.locationId,
    status: "Completed",
    laborBillRate: 100
  });
  await f.addDatedTime(job.id, 3, f.middleMonth.start);
  const draft = await invokePosting(
    handlesOf(f.ctx),
    "create-service-invoice",
    { serviceJobId: job.id },
    createServiceInvoice
  );
  expect(draft.error).toBeNull();
  const invoiceId = draft.data!.salesInvoiceId;
  const editor = crypto.randomUUID();
  await db
    .insertInto("user")
    .values({ id: editor, email: `${editor}@example.test` })
    .execute();
  await db
    .insertInto("userToCompany")
    .values({ userId: editor, companyId: f.companyId, role: "employee" })
    .execute();
  await db
    .insertInto("permission")
    .values({
      companyId: f.companyId,
      userId: editor,
      module: "Invoicing",
      level: "Edit",
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  const asEditor = <T>(write: (tx: Db) => Promise<T>) =>
    db.transaction().execute(async (tx) => {
      await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: editor, role: "authenticated" })}, true)`.execute(
        tx
      );
      await sql`SET LOCAL ROLE authenticated`.execute(tx);
      return write(tx);
    });
  const line = {
    companyId: f.companyId,
    invoiceId,
    invoiceLineType: "Service" as const,
    serviceJobId: job.id,
    quantity: 1,
    unitPrice: 100,
    unitOfMeasureCode: "EA",
    createdBy: editor
  };
  const normal = await asEditor((tx) =>
    tx
      .insertInto("salesInvoiceLine")
      .values(line)
      .returning(["id", "serviceJobFinalBilling"])
      .executeTakeFirstOrThrow()
  );
  expect(normal.serviceJobFinalBilling).toBe(false);
  const refusal =
    "Only the invoicing service can change service job billing evidence";
  await expect(
    asEditor((tx) =>
      tx
        .insertInto("salesInvoiceLine")
        .values({ ...line, serviceJobFinalBilling: true })
        .execute()
    )
  ).rejects.toThrow(refusal);
  await expect(
    asEditor((tx) =>
      tx
        .updateTable("salesInvoiceLine")
        .set({ serviceJobFinalBilling: true })
        .where("companyId", "=", f.companyId)
        .where("id", "=", normal.id)
        .execute()
    )
  ).rejects.toThrow(refusal);
  await expect(
    asEditor((tx) =>
      tx
        .updateTable("salesInvoiceLine")
        .set({ serviceJobPartialBilling: true })
        .where("companyId", "=", f.companyId)
        .where("id", "=", normal.id)
        .execute()
    )
  ).rejects.toThrow(/Only the invoicing service/);
});

test.for([20, 100])(
  "a later void restores earnings only in the void month when the final bill had a %s%% discount before any accrual",
  async (percent, { db, client }) => {
    const f = await serviceRecognitionFixture(db, client);
    const discount = percent / 100;
    const job = await f.addJob({
      locationId: f.locationId,
      status: "Completed",
      laborBillRate: 100
    });
    await f.addDatedTime(job.id, 3, f.middleMonth.start);
    const propose = (periodEnd: string) =>
      createRevenueRecognitionRun(f.opCtx, {
        type: "Revenue Recognition",
        periodEnd
      });
    let invoiceId: string;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(`${f.middleMonth.start}T18:00:00Z`);
      ({ invoiceId } = await f.invoiceAndPost(job.id, discount));
    } finally {
      vi.useRealTimers();
    }
    const invoice = await db
      .selectFrom("salesInvoice")
      .select(["status", "totalAmount"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow();
    expect(invoice.status).toBe("Submitted");
    expect(Number(invoice.totalAmount)).toBe(300 * (1 - discount));
    expect((await f.balancesByPeriod()).byPeriod[f.middleMonth.end]).toEqual(
      discount === 1
        ? undefined
        : {
            ar: 240,
            serviceRevenue: 240
          }
    );
    expect(await propose(f.middleMonth.end)).toBeRefused({ category: "rule" });
    expect((await f.postInvoice(invoiceId, "void")).error).toBeNull();
    const lines = await db
      .selectFrom("salesInvoiceLine")
      .select("serviceJobFinalBilling")
      .where("companyId", "=", f.companyId)
      .where("invoiceId", "=", invoiceId)
      .where("serviceJobId", "=", job.id)
      .execute();
    expect(lines).toEqual([{ serviceJobFinalBilling: true }]);
    expect(await propose(f.middleMonth.end)).toBeRefused({
      category: "rule",
      message: "Nothing to post for this period"
    });

    // On upgrade an already voided bill has neither a final flag nor a live job link.
    await db
      .updateTable("salesInvoiceLine")
      .set({ serviceJobFinalBilling: false })
      .where("companyId", "=", f.companyId)
      .where("invoiceId", "=", invoiceId)
      .where("serviceJobId", "=", job.id)
      .executeTakeFirstOrThrow();
    const before = await f.balancesByPeriod();
    expect(await propose(f.middleMonth.end)).toBeRefused({
      category: "rule",
      message: expect.stringContaining("final bill")
    });
    expect(await f.balancesByPeriod()).toEqual(before);
    const run = unwrap(await propose(f.currentMonth.end));
    unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    expect((await f.balancesByPeriod()).cumulative).toEqual({
      ...(discount === 1 ? {} : { ar: 0 }),
      contractAsset: 300,
      serviceRevenue: 300
    });
    expect(await propose(f.currentMonth.end)).toBeRefused({ category: "rule" });
  }
);

test("a later void of a discounted installment preserves the unpaid portion of the earned job price", async ({
  db,
  client
}) => {
  const f = await serviceRecognitionFixture(db, client);
  const job = await f.addJob({
    locationId: f.locationId,
    status: "In Progress",
    laborBillRate: 100
  });
  await f.addDatedTime(job.id, 3, f.middleMonth.start);
  let invoiceId: string;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(f.middleMonth.start + "T18:00:00Z");
    ({ invoiceId } = await f.draftAndPostPartialInvoice({
      key: "discount",
      serviceJobId: job.id,
      amount: 125,
      discountPercent: 0.2
    }));
  } finally {
    vi.useRealTimers();
  }
  const evidence = await db
    .selectFrom("salesInvoiceLine")
    .select(["serviceJobPartialBilling", "serviceJobFinalBilling"])
    .where("companyId", "=", f.companyId)
    .where("invoiceId", "=", invoiceId)
    .execute();
  expect(evidence).toEqual([
    { serviceJobPartialBilling: true, serviceJobFinalBilling: false }
  ]);
  expect((await f.balancesByPeriod()).byPeriod[f.middleMonth.end]?.ar).toBe(
    100
  );
  expect((await f.postInvoice(invoiceId, "void")).error).toBeNull();
  const result = await createRevenueRecognitionRun(f.opCtx, {
    type: "Revenue Recognition",
    periodEnd: f.middleMonth.end
  });
  const run = unwrap(result);
  unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
  expect(
    (await f.balancesByPeriod()).byPeriod[f.middleMonth.end]
  ).toMatchObject({ contractAsset: 200, serviceRevenue: 300 });
});

test("partial invoices reconcile identically in accrual-first and invoice-first orders", async ({
  db,
  client
}) => {
  const runCase = async (order: "accrual-first" | "invoice-first") => {
    const f = await serviceRecognitionFixture(db, client);
    const job = await f.addJob({
      locationId: f.locationId,
      status: "In Progress",
      laborBillRate: 95
    });
    await f.addDatedTime(job.id, 3, f.priorMonth.start);

    if (order === "accrual-first") {
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
      await f.draftAndPostPartialInvoice({
        key: "a1",
        serviceJobId: job.id,
        amount: 100
      });
      const mid = await f.balancesByPeriod();
      expect(mid.cumulative).toEqual({
        ar: 100,
        contractAsset: 185,
        serviceRevenue: 285
      });
      expect(
        await reverseRevenueRecognitionRun(f.opCtx, { runId: run.id })
      ).toBeRefused({ category: "rule" });
      expect(await f.balancesByPeriod()).toEqual(mid);
      await f.draftAndPostPartialInvoice({
        key: "a2",
        serviceJobId: job.id,
        amount: 185
      });
    } else {
      await f.draftAndPostPartialInvoice({
        key: "i1",
        serviceJobId: job.id,
        amount: 100
      });
      await f.draftAndPostPartialInvoice({
        key: "i2",
        serviceJobId: job.id,
        amount: 185
      });
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    }

    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 285,
      serviceRevenue: 285
    });
    expect(balances.byPeriod[f.currentMonth.end]?.ar).toBe(285);
    expect(balances.byPeriod[f.currentMonth.end]?.contractAsset).toBe(-285);
    expect(balances.byPeriod[f.currentMonth.end]?.serviceRevenue ?? 0).toBe(0);
    expect(balances.cumulative).toEqual({
      ar: 285,
      contractAsset: 0,
      serviceRevenue: 285
    });
  };

  await runCase("accrual-first");
  await runCase("invoice-first");
});

test("voiding a linked invoice and reversing a recognition run never lose accruals or double-reverse", async ({
  db,
  client
}) => {
  // 1) Invoice-first -> Post run -> Void invoice -> Reverse run (zero double reversal).
  const f1 = await serviceRecognitionFixture(db, client);
  const job1 = await f1.addJob({
    locationId: f1.locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f1.addDatedTime(job1.id, 3, f1.priorMonth.start);
  const inv1 = await f1.invoiceAndPost(job1.id);
  const run1 = unwrap(
    await createRevenueRecognitionRun(f1.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f1.priorMonth.end
    })
  );
  unwrap(await postRevenueRecognitionRun(f1.opCtx, { runId: run1.id }));

  expect((await f1.postInvoice(inv1.invoiceId, "void")).error).toBeNull();
  const afterVoid = await f1.balancesByPeriod();
  expect(afterVoid.byPeriod[f1.priorMonth.end]).toEqual({
    contractAsset: 285,
    serviceRevenue: 285
  });
  expect(afterVoid.byPeriod[f1.currentMonth.end]).toEqual({
    ar: 0,
    contractAsset: 0,
    serviceRevenue: 0
  });
  expect(afterVoid.cumulative).toEqual({
    ar: 0,
    contractAsset: 285,
    serviceRevenue: 285
  });

  // Schedule row is unlinked again and the reclass journal was marked Reversed.
  const sched1 = await db
    .selectFrom("revenueRecognitionSchedule")
    .select(["status", "billedBySalesInvoiceLineId"])
    .where("companyId", "=", f1.companyId)
    .where("serviceJobId", "=", job1.id)
    .executeTakeFirstOrThrow();
  expect(sched1).toEqual({
    status: "Posted",
    billedBySalesInvoiceLineId: null
  });

  // Now reversing the prior run reverses ONLY the prior accrual (never double-reversing reclass).
  unwrap(await reverseRevenueRecognitionRun(f1.opCtx, { runId: run1.id }));
  const afterRunReverse = await f1.balancesByPeriod();
  expect(afterRunReverse.cumulative).toEqual({
    ar: 0,
    contractAsset: 0,
    serviceRevenue: 0
  });

  // 2) Invoice-first -> Post run -> Reverse run -> Re-post run.
  const f2 = await serviceRecognitionFixture(db, client);
  const job2 = await f2.addJob({
    locationId: f2.locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f2.addDatedTime(job2.id, 3, f2.priorMonth.start);
  await f2.invoiceAndPost(job2.id);
  const run2 = unwrap(
    await createRevenueRecognitionRun(f2.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f2.priorMonth.end
    })
  );
  unwrap(await postRevenueRecognitionRun(f2.opCtx, { runId: run2.id }));
  unwrap(await reverseRevenueRecognitionRun(f2.opCtx, { runId: run2.id }));
  const afterReverseOnly = await f2.balancesByPeriod();
  expect(afterReverseOnly.byPeriod[f2.priorMonth.end]).toEqual({
    contractAsset: 0,
    serviceRevenue: 0
  });
  expect(afterReverseOnly.cumulative).toEqual({
    ar: 285,
    contractAsset: 0,
    serviceRevenue: 285
  });

  unwrap(await postRevenueRecognitionRun(f2.opCtx, { runId: run2.id }));
  const afterRepost = await f2.balancesByPeriod();
  expect(afterRepost.byPeriod[f2.priorMonth.end]).toEqual({
    contractAsset: 285,
    serviceRevenue: 285
  });
  expect(afterRepost.cumulative).toEqual({
    ar: 285,
    contractAsset: 0,
    serviceRevenue: 285
  });

  // 3) Accrual-first -> Post run -> Post invoice -> Reverse run refused until invoice is voided.
  const f3 = await serviceRecognitionFixture(db, client);
  const job3 = await f3.addJob({
    locationId: f3.locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f3.addDatedTime(job3.id, 3, f3.priorMonth.start);
  const run3 = unwrap(
    await createRevenueRecognitionRun(f3.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f3.priorMonth.end
    })
  );
  unwrap(await postRevenueRecognitionRun(f3.opCtx, { runId: run3.id }));
  const inv3 = await f3.invoiceAndPost(job3.id);

  const blockedReverse = await reverseRevenueRecognitionRun(f3.opCtx, {
    runId: run3.id
  });
  expect(blockedReverse).toBeRefused({
    category: "rule",
    message: expect.stringContaining(inv3.readableId)
  });

  expect((await f3.postInvoice(inv3.invoiceId, "void")).error).toBeNull();
  unwrap(await reverseRevenueRecognitionRun(f3.opCtx, { runId: run3.id }));
  expect((await f3.balancesByPeriod()).cumulative).toEqual({
    ar: 0,
    contractAsset: 0,
    serviceRevenue: 0
  });
});

test("a credit memo applied to a later-period service invoice yields identical balances in either order", async ({
  db,
  client
}) => {
  const runCase = async (order: "accrual-first" | "invoice-first") => {
    const f = await serviceRecognitionFixture(db, client);
    const job = await f.addJob({
      locationId: f.locationId,
      status: "Completed",
      laborBillRate: 95
    });
    await f.addDatedTime(job.id, 3, f.priorMonth.start);

    if (order === "accrual-first") {
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
      const inv = await f.invoiceAndPost(job.id);
      await f.postCreditMemoOnInvoice({
        key: order,
        invoiceId: inv.invoiceId,
        amount: 85
      });
    } else {
      const inv = await f.invoiceAndPost(job.id);
      await f.postCreditMemoOnInvoice({
        key: order,
        invoiceId: inv.invoiceId,
        amount: 85
      });
      const run = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
    }

    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 285,
      serviceRevenue: 285
    });
    expect(balances.cumulative.ar).toBe(200);
    expect(balances.cumulative.contractAsset).toBe(0);
    expect(
      (balances.cumulative.serviceRevenue ?? 0) +
        (balances.cumulative.sales ?? 0) +
        (balances.cumulative.salesReturns ?? 0)
    ).toBe(200);

    // Rerunning recognition does not re-accrue the credited $85.
    const rerun = await createRevenueRecognitionRun(f.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f.currentMonth.end
    });
    expect(rerun).toBeRefused({ category: "rule" });
  };

  await runCase("accrual-first");
  await runCase("invoice-first");
});

test("reclassification into a closed target period is rejected with affected document IDs", async ({
  db,
  client
}) => {
  const f = await serviceRecognitionFixture(db, client);
  const job = await f.addJob({
    locationId: f.locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f.addDatedTime(job.id, 3, f.priorMonth.start);
  const inv = await f.invoiceAndPost(job.id);

  const run = unwrap(
    await createRevenueRecognitionRun(f.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f.priorMonth.end
    })
  );

  // Close the current month where the invoice posted.
  const currentPeriodId = f.periodIds.get(f.currentMonth.end)!;
  await db
    .updateTable("accountingPeriod")
    .set({
      closeStatus: "Closed",
      closedAt: datetime.timestamp(),
      closedBy: PROJECT_TEST_USER
    })
    .where("id", "=", currentPeriodId)
    .where("companyId", "=", f.companyId)
    .execute();

  const refused = await postRevenueRecognitionRun(f.opCtx, { runId: run.id });
  expect(refused).toBeRefused({
    category: "validation",
    message: expect.stringContaining(inv.readableId)
  });
  if (refused.isErr()) {
    expect(refused.error.message).toContain(job.serviceJobId);
    expect(refused.error.message).toContain(f.today);
  }

  // Entire transaction rolled back: run remains Draft and prior period has $0.
  const runStatus = await db
    .selectFrom("revenueRecognitionRun")
    .select("status")
    .where("id", "=", run.id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(runStatus.status).toBe("Draft");
  expect(
    (await f.balancesByPeriod()).byPeriod[f.priorMonth.end]
  ).toBeUndefined();

  // Reopen the period and verify posting now succeeds.
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Open", closedAt: null, closedBy: null })
    .where("id", "=", currentPeriodId)
    .where("companyId", "=", f.companyId)
    .execute();
  unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: run.id }));
  expect((await f.balancesByPeriod()).cumulative).toEqual({
    ar: 285,
    contractAsset: 0,
    serviceRevenue: 285
  });
});

test("Fixed Price and Warranty service jobs reconcile across periods in either order", async ({
  db,
  client
}) => {
  const runFixedPrice = async (order: "accrual-first" | "invoice-first") => {
    const f = await serviceRecognitionFixture(db, client);
    const job = await f.addJob({
      locationId: f.locationId,
      billingMethod: "Fixed Price",
      estimateStatus: "Accepted",
      status: "Completed"
    });
    const warranty = await f.addJob({
      locationId: f.locationId,
      coverage: "Warranty",
      status: "Completed",
      laborBillRate: 95
    });
    await db
      .updateTable("serviceJob")
      .set({
        fixedPrice: 1000,
        completedAt: `${f.middleMonth.start}T12:00:00Z`
      })
      .where("id", "=", job.id)
      .where("companyId", "=", f.companyId)
      .execute();
    await db
      .insertInto("serviceJobEstimateLine")
      .values({
        serviceJobId: job.id,
        itemId: null,
        quantity: 10,
        unitPrice: 100,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await f.addDatedTime(job.id, 4, f.priorMonth.start);
    await f.addDatedTime(warranty.id, 2, f.priorMonth.start);

    if (order === "accrual-first") {
      const r1 = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: r1.id }));
      const r2 = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.middleMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: r2.id }));
      await f.invoiceAndPost(job.id);
    } else {
      await f.invoiceAndPost(job.id);
      const r1 = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.priorMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: r1.id }));
      const r2 = unwrap(
        await createRevenueRecognitionRun(f.opCtx, {
          type: "Revenue Recognition",
          periodEnd: f.middleMonth.end
        })
      );
      unwrap(await postRevenueRecognitionRun(f.opCtx, { runId: r2.id }));
    }

    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 400,
      serviceRevenue: 400
    });
    expect(balances.byPeriod[f.middleMonth.end]).toEqual({
      contractAsset: 600,
      serviceRevenue: 600
    });
    expect(balances.byPeriod[f.currentMonth.end]?.ar).toBe(1000);
    expect(balances.byPeriod[f.currentMonth.end]?.contractAsset).toBe(-1000);
    expect(balances.byPeriod[f.currentMonth.end]?.serviceRevenue ?? 0).toBe(0);
    expect(balances.cumulative).toEqual({
      ar: 1000,
      contractAsset: 0,
      serviceRevenue: 1000
    });
  };

  await runFixedPrice("accrual-first");
  await runFixedPrice("invoice-first");
});

test("concurrent invoice posting and recognition run posting serialize cleanly without double revenue", async ({
  db,
  client,
  connect
}) => {
  const f = await serviceRecognitionFixture(db, client);
  const job = await f.addJob({
    locationId: f.locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f.addDatedTime(job.id, 3, f.priorMonth.start);

  const run = unwrap(
    await createRevenueRecognitionRun(f.opCtx, {
      type: "Revenue Recognition",
      periodEnd: f.priorMonth.end
    })
  );
  const createdInvoice = await invokePosting(
    handlesOf(f.ctx),
    "create-service-invoice",
    { serviceJobId: job.id },
    createServiceInvoice
  );
  expect(createdInvoice.error).toBeNull();
  const invoiceId = createdInvoice.data!.salesInvoiceId;

  const [blocker, invoiceConn, runConn] = await Promise.all([
    connect(),
    connect(),
    connect()
  ]);
  const blockerPid = await backendPid(blocker);
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held!: () => void;
  const isHeld = new Promise<void>((resolve) => {
    held = resolve;
  });
  let holding: Promise<void> | undefined;

  try {
    holding = blocker.transaction().execute(async (trx) => {
      await lockContractPositions(trx, f.companyId);
      held();
      await released;
    });
    await isHeld;

    const runOpCtx = operationContext(
      { db: runConn, companyId: f.companyId, groupId: f.groupId },
      client,
      PROJECT_TEST_USER
    );
    const invoicePost = f.postInvoice(invoiceId, "post", invoiceConn);
    const runPost = postRevenueRecognitionRun(runOpCtx, { runId: run.id });

    // Wait until both writers queue behind the position lock.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const blocked = await sql<{ count: string }>`
        SELECT count(*) AS count
        FROM pg_stat_activity
        WHERE pid <> ${blockerPid}
          AND ${blockerPid} = ANY(pg_blocking_pids(pid))
      `.execute(db);
      if (Number(blocked.rows[0]?.count ?? 0) >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    release();
    await holding;

    const [invoiceResult, runResult] = await Promise.all([
      invoicePost,
      runPost
    ]);
    unwrap(runResult);
    // If the recognition run acquired the lock first, the invoice detects the
    // changed Posted accrual snapshot and refuses cleanly; retrying settles it.
    if (invoiceResult.error) {
      expect(invoiceResult.error.message).toContain("accrued revenue changed");
      const retry = await f.postInvoice(invoiceId, "post");
      expect(retry.error).toBeNull();
    }

    const balances = await f.balancesByPeriod();
    expect(balances.byPeriod[f.priorMonth.end]).toEqual({
      contractAsset: 285,
      serviceRevenue: 285
    });
    expect(balances.cumulative).toEqual({
      ar: 285,
      contractAsset: 0,
      serviceRevenue: 285
    });
  } finally {
    release();
    await holding?.catch(() => undefined);
  }
});
