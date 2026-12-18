// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A sales order shipment posted on the day its goods left: the shipment, its
// stock movements, its cost of goods and its journal all take that day, and a
// day the books cannot take writes nothing.

import { parseDate } from "@internationalized/date";
import {
  type Company,
  newJournals,
  seedBatch,
  stampCutover,
  USER
} from "@tests/helpers/company";
import { draftSalesOrderShipment, stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postShipment,
  SHIPMENT_DATE_AFTER_TODAY_ERROR,
  SHIPMENT_DATE_FIXED_ASSET_ERROR
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

const shippedOn = "2026-11-20";

/** Accounting enabled on November 1 with an open November period. */
function enableAccountingInNovember(company: Company) {
  return stampCutover({
    ...company,
    cutoverDate: "2026-11-01",
    periodEnd: "2026-11-30",
    fiscalYear: 2026,
    periodNumber: 11
  });
}

function post(company: Company, shipmentId: string, postingDate?: string) {
  return invokePosting(
    handlesOf(company.ctx),
    "post-shipment",
    { type: "post", shipmentId, postingDate },
    postShipment
  );
}

/** What a post writes for the shipment, with every date as text. */
async function footprint(company: Company, shipmentId: string) {
  const { db, companyId } = company;
  const [shipment, itemLedger, costLedger, orderLines] = await Promise.all([
    db
      .selectFrom("shipment")
      .select([
        "status",
        sql<string | null>`"postingDate"::text`.as("postingDate")
      ])
      .where("companyId", "=", companyId)
      .where("id", "=", shipmentId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("itemLedger")
      .select(sql<string>`"postingDate"::text`.as("postingDate"))
      .where("companyId", "=", companyId)
      .where("documentId", "=", shipmentId)
      .execute(),
    db
      .selectFrom("costLedger")
      .select(sql<string>`"postingDate"::text`.as("postingDate"))
      .where("companyId", "=", companyId)
      .where("documentId", "=", shipmentId)
      .execute(),
    db
      .selectFrom("salesOrderLine")
      .select(sql<string | null>`"sentDate"::text`.as("sentDate"))
      .where("companyId", "=", companyId)
      .execute()
  ]);
  return { shipment, itemLedger, costLedger, orderLines };
}

async function journalDates(company: Company, journalIds: string[]) {
  return company.db
    .selectFrom("journal")
    .select(sql<string>`"postingDate"::text`.as("postingDate"))
    .where("companyId", "=", company.companyId)
    .where("id", "in", journalIds)
    .execute();
}

test("a sales order shipment posted on a past day dates its stock, cost of goods and journal on that day, in that day's period", async ({
  company
}) => {
  const periodId = await enableAccountingInNovember(company);
  await stockPart(company, 10);
  const shipmentId = await draftSalesOrderShipment(company);

  const journals = await newJournals(company, async () => {
    expect((await post(company, shipmentId, shippedOn)).error).toBeNull();
  });

  expect(journals).toEqual([
    expect.objectContaining({ status: "Posted", accountingPeriodId: periodId })
  ]);
  expect(
    await journalDates(
      company,
      journals.map((journal) => journal.id)
    )
  ).toEqual([{ postingDate: shippedOn }]);
  const after = await footprint(company, shipmentId);
  expect(after.shipment).toEqual({ status: "Posted", postingDate: shippedOn });
  expect(after.itemLedger).toEqual([{ postingDate: shippedOn }]);
  expect(after.costLedger).toEqual([{ postingDate: shippedOn }]);
  expect(after.orderLines).toEqual([{ sentDate: shippedOn }]);
});

test("a sales order shipment posted with no date, or today's, posts today", async ({
  company
}) => {
  await enableAccountingInNovember(company);
  await stockPart(company, 10);
  const first = await draftSalesOrderShipment(company, "1");
  const second = await draftSalesOrderShipment(company, "2");

  expect((await post(company, first)).error).toBeNull();
  expect((await post(company, second, company.today)).error).toBeNull();

  for (const shipmentId of [first, second]) {
    const after = await footprint(company, shipmentId);
    expect(after.shipment.postingDate).toBe(company.today);
    expect(after.itemLedger).toEqual([{ postingDate: company.today }]);
  }
});

test("before accounting setup a past day posts a Provisional journal on that day", async ({
  company
}) => {
  await stockPart(company, 10);
  const shipmentId = await draftSalesOrderShipment(company);

  const journals = await newJournals(company, async () => {
    expect((await post(company, shipmentId, shippedOn)).error).toBeNull();
  });

  expect(journals).toEqual([
    expect.objectContaining({ status: "Provisional", accountingPeriodId: null })
  ]);
  expect(
    await journalDates(
      company,
      journals.map((journal) => journal.id)
    )
  ).toEqual([{ postingDate: shippedOn }]);
  expect((await footprint(company, shipmentId)).shipment.postingDate).toBe(
    shippedOn
  );
});

test("a shipment dated on the cutover day posts on it", async ({ company }) => {
  await enableAccountingInNovember(company);
  await stockPart(company, 10);
  const shipmentId = await draftSalesOrderShipment(company);

  expect((await post(company, shipmentId, "2026-11-01")).error).toBeNull();

  expect((await footprint(company, shipmentId)).shipment).toEqual({
    status: "Posted",
    postingDate: "2026-11-01"
  });
});

test.for([
  {
    when: "that does not exist",
    date: () => "2026-02-30",
    message: "Use a shipment date in YYYY-MM-DD form."
  },
  {
    when: "with a two-digit year, before accounting setup,",
    date: () => "0025-11-20",
    withoutAccounting: true,
    message:
      "The year 25 is before 1900. Check the date and enter all four digits of the year."
  },
  {
    when: "after today",
    date: (company: Company) =>
      parseDate(company.today).add({ days: 1 }).toString(),
    message: SHIPMENT_DATE_AFTER_TODAY_ERROR
  },
  {
    when: "before the cutover",
    date: () => "2026-10-31",
    message:
      "The shipment date cannot be before the accounting cutover (2026-11-01)."
  },
  {
    when: "in a closed period",
    date: () => shippedOn,
    close: "Closed" as const,
    message: `The accounting period of ${shippedOn} is closed. Reopen it, or post on a date in an open period.`
  },
  {
    when: "in a locked period",
    date: () => shippedOn,
    close: "Locked" as const,
    message: `The accounting period of ${shippedOn} is locked. Unlock it, or post on a date in an open period.`
  }
])(
  "a shipment date $when is refused and writes nothing",
  async ({ date, close, withoutAccounting, message }, { company }) => {
    const periodId = withoutAccounting
      ? null
      : await enableAccountingInNovember(company);
    await stockPart(company, 10);
    const shipmentId = await draftSalesOrderShipment(company);
    if (close && periodId) {
      await company.db
        .updateTable("accountingPeriod")
        .set({ closeStatus: close })
        .where("id", "=", periodId)
        .where("companyId", "=", company.companyId)
        .execute();
    }
    const before = await footprint(company, shipmentId);

    const journals = await newJournals(company, async () => {
      expect(
        (await post(company, shipmentId, date(company))).error?.message
      ).toBe(message);
    });

    expect(journals).toEqual([]);
    expect(await footprint(company, shipmentId)).toEqual(before);
  }
);

test("a shipment that sells a fixed asset on a past day is refused and writes nothing", async ({
  company
}) => {
  await enableAccountingInNovember(company);
  await stockPart(company, 10);
  const classId = `${company.prefix}-asset-class`;
  const assetId = `${company.prefix}-asset`;
  const filler = company.account("filler");
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: classId,
        name: "Machinery",
        assetAccountId: filler,
        accumulatedDepreciationAccountId: filler,
        depreciationExpenseAccountId: filler,
        lossOnDisposalAccountId: filler,
        gainOnDisposalAccountId: filler,
        writeOffAccountId: filler,
        writeDownAccountId: filler,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: assetId,
        fixedAssetId: "FA-1",
        name: "Press",
        fixedAssetClassId: classId,
        status: "Active",
        acquisitionCost: 1200,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipmentId = await draftSalesOrderShipment(company, "1", assetId);
  const before = await footprint(company, shipmentId);

  const journals = await newJournals(company, async () => {
    expect((await post(company, shipmentId, shippedOn)).error?.message).toBe(
      SHIPMENT_DATE_FIXED_ASSET_ERROR
    );
  });

  expect(journals).toEqual([]);
  expect(await footprint(company, shipmentId)).toEqual(before);
});

test("a period locked after the date check still refuses the shipment and writes nothing", async ({
  company,
  connect
}) => {
  const periodId = await enableAccountingInNovember(company);
  await stockPart(company, 10);
  const shipmentId = await draftSalesOrderShipment(company);
  const before = await footprint(company, shipmentId);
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
      "post-shipment",
      { type: "post", shipmentId, postingDate: shippedOn },
      postShipment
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
  expect(await footprint(company, shipmentId)).toEqual(before);
});
