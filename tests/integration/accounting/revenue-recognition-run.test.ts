// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A revenue recognition run from Draft to books and back: it moves deferred
// revenue to sales, each month in its own period.

import { expectRefusal } from "@carbon/testing/result";
import { seed, unwrap } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createBillingCompany } from "@tests/helpers/project-billing";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  createRevenueRecognitionRun,
  postRevenueRecognitionRun,
  recalculateRevenueRecognitionRun,
  reverseRevenueRecognitionRun
} from "~/modules/accounting/accounting.server";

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
  expect(expectRefusal(stale)).toMatchObject({ category: "conflict" });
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
  expect(expectRefusal(draft)).toMatchObject({ category: "rule" });

  unwrap(await postRevenueRecognitionRun(f.ctx, { runId: id }));
  const again = await postRevenueRecognitionRun(f.ctx, { runId: id });
  expect(expectRefusal(again)).toMatchObject({ category: "conflict" });
  expect(await f.books()).toEqual(POSTED);
});
