// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A depreciation run from Draft to books and back. A run covers every month
// since the last posted one, and posts each in its own period.

import { endOfMonth, parseDate } from "@internationalized/date";
import {
  insertCompany,
  newCompany,
  seed,
  unwrap,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import {
  createDepreciationRun,
  placeFixedAssetInService,
  postDepreciationRun,
  recalculateDepreciationRun,
  reverseDepreciationRun
} from "~/modules/accounting/accounting.server";

const ACCOUNTS = {
  machinery: "Asset",
  accumulated: "Asset",
  depreciation: "Expense",
  "deferred-tax": "Liability",
  "deferred-tax-expense": "Expense"
} as const;

type Client = Parameters<typeof operationContext>[1];
type Asset = {
  status?: "Draft" | "Active";
  cost: number;
  residualPercent?: number;
  months: number;
  accumulated?: number;
  /** Straight line for tax, over these months. */
  taxMonths?: number;
  /** Null for an asset bought and not yet placed in service. */
  inService?: string | null;
};

/** A company whose books and whose `assets`, all straight line, start in
 *  January 2026, with an open period for each month to May. */
async function createRegister(
  db: Db,
  client: Client,
  assets: Record<string, Asset>,
  { taxRate }: { taxRate?: number } = {}
) {
  const company = newCompany<keyof typeof ACCOUNTS>();
  const { prefix, companyId, account } = company;
  const assetClassId = `${prefix}-class`;
  const assetId = (key: string) => `${prefix}-${key}`;
  await seed({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        otherwise: "machinery",
        deferredTaxLiabilityAccountId: "deferred-tax",
        deferredTaxExpenseAccountId: "deferred-tax-expense"
      },
      cutover: "2026-01-01",
      sequences: { journalEntry: "JE-", depreciationRun: "DR-" }
    });
    await trx
      .insertInto("accountingPeriod")
      .values(
        [1, 2, 3, 4, 5].map((month) => {
          const start = parseDate(`2026-0${month}-01`);
          return {
            startDate: start.toString(),
            endDate: endOfMonth(start).toString(),
            fiscalYear: 2026,
            periodNumber: month,
            status: month === 1 ? ("Active" as const) : ("Inactive" as const),
            closeStatus: "Open" as const,
            companyId,
            createdBy: USER
          };
        })
      )
      .execute();
    await trx
      .updateTable("companySettings")
      .set({
        assetTaxDepreciationEnabled: taxRate !== undefined,
        assetTaxRate: taxRate ?? null
      })
      .where("id", "=", companyId)
      .execute();
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: assetClassId,
        name: "Machinery",
        assetAccountId: account("machinery"),
        accumulatedDepreciationAccountId: account("accumulated"),
        depreciationExpenseAccountId: account("depreciation"),
        writeOffAccountId: account("depreciation"),
        writeDownAccountId: account("depreciation"),
        gainOnDisposalAccountId: account("depreciation"),
        lossOnDisposalAccountId: account("depreciation"),
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values(
        Object.entries(assets).map(([key, asset]) => ({
          id: assetId(key),
          fixedAssetId: key,
          name: key,
          fixedAssetClassId: assetClassId,
          status: asset.status ?? ("Active" as const),
          depreciationMethod: "Straight Line" as const,
          usefulLifeMonths: asset.months,
          residualValuePercent: asset.residualPercent ?? 0,
          acquisitionCost: asset.cost,
          acquisitionDate: "2026-01-15",
          depreciationStartDate:
            asset.inService === undefined ? "2026-01-15" : asset.inService,
          accumulatedDepreciation: asset.accumulated ?? 0,
          taxDepreciationMethod: asset.taxMonths
            ? ("Straight Line" as const)
            : null,
          taxUsefulLifeMonths: asset.taxMonths ?? null,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  return {
    ...company,
    db,
    assetId,
    ctx: operationContext({ ...company, db }, client, USER),
    run: async (id: string) => {
      const { status } = await db
        .selectFrom("depreciationRun")
        .select("status")
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      const lines = await db
        .selectFrom("depreciationRunLine as line")
        .innerJoin("fixedAsset as asset", "asset.id", "line.fixedAssetId")
        .select([
          "asset.fixedAssetId",
          "line.periodEnd",
          "line.amount",
          "line.taxAmount"
        ])
        .where("line.depreciationRunId", "=", id)
        .where("line.companyId", "=", companyId)
        .orderBy("asset.fixedAssetId")
        .orderBy("line.periodEnd")
        .execute();
      return {
        status,
        lines: lines.map((line) => [
          line.fixedAssetId,
          line.periodEnd,
          Number(line.amount),
          line.taxAmount === null ? null : Number(line.taxAmount)
        ])
      };
    },
    /** Each journal in the books: its date, its period's end and its lines in
     *  each account's natural balance. */
    journals: async () => {
      const rows = await db
        .selectFrom("journal")
        .innerJoin("journalLine as line", "line.journalId", "journal.id")
        .innerJoin("accountingPeriod as period", (join) =>
          join
            .onRef("period.id", "=", "journal.accountingPeriodId")
            .onRef("period.companyId", "=", "journal.companyId")
        )
        .select([
          "journal.id",
          "journal.status",
          "journal.postingDate",
          "period.endDate",
          "line.accountId",
          "line.amount"
        ])
        .where("journal.companyId", "=", companyId)
        .orderBy("journal.postingDate")
        .orderBy("line.accountId")
        .execute();
      const journals = new Map<string, unknown[]>();
      for (const row of rows) {
        const journal = journals.get(row.id) ?? [
          row.status,
          row.postingDate,
          row.endDate
        ];
        journal.push([
          row.accountId!.slice(prefix.length + 1),
          Number(row.amount)
        ]);
        journals.set(row.id, journal);
      }
      return [...journals.values()];
    },
    balances: async () => {
      const rows = await db
        .selectFrom("journalLine as line")
        .innerJoin("journal", "journal.id", "line.journalId")
        .select(["line.accountId", "line.amount"])
        .where("line.companyId", "=", companyId)
        .where("journal.status", "in", ["Posted", "Reversed"])
        .execute();
      const balances: Record<string, number> = {};
      for (const row of rows) {
        const name = row.accountId!.slice(prefix.length + 1);
        balances[name] = (balances[name] ?? 0) + Number(row.amount);
      }
      return balances;
    },
    /** The day the asset went into service, or null. */
    inService: async (key: string) =>
      (
        await db
          .selectFrom("fixedAsset")
          .select("depreciationStartDate")
          .where("id", "=", assetId(key))
          .where("companyId", "=", companyId)
          .executeTakeFirstOrThrow()
      ).depreciationStartDate,
    asset: async (key: string) => {
      const asset = await db
        .selectFrom("fixedAsset")
        .select([
          "status",
          "accumulatedDepreciation",
          "accumulatedTaxDepreciation"
        ])
        .where("id", "=", assetId(key))
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      return {
        status: asset.status,
        book: Number(asset.accumulatedDepreciation),
        tax: Number(asset.accumulatedTaxDepreciation)
      };
    }
  };
}

// 12,000 less 10% over 36 months: 300 a month. For tax 12,000 over 24: 500 a
// month. At 25% the difference defers 50 of tax a month.
const PRESS = { cost: 12000, residualPercent: 10, months: 36, taxMonths: 24 };

test("a run three months behind posts each month in its own period, and is reversed and posted again", async ({
  db,
  client
}) => {
  const f = await createRegister(
    db,
    client,
    { press: PRESS, unregistered: { ...PRESS, status: "Draft" } },
    { taxRate: 25 }
  );

  const { id } = unwrap(
    // A day stands for its month.
    await createDepreciationRun(f.ctx, { periodEnd: "2026-03-10" })
  );
  const lines = [
    ["press", "2026-01-31", 300, 500],
    ["press", "2026-02-28", 300, 500],
    ["press", "2026-03-31", 300, 500]
  ];
  expect(await f.run(id)).toEqual({ status: "Draft", lines });
  expect(await f.journals()).toEqual([]);

  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));

  const month = (end: string, status = "Posted") => ({
    book: [status, end, end, ["accumulated", -300], ["depreciation", 300]],
    tax: [status, end, end, ["deferred-tax", 50], ["deferred-tax-expense", 50]]
  });
  const [january, february, march] = [
    month("2026-01-31"),
    month("2026-02-28"),
    month("2026-03-31")
  ];
  const journals = await f.journals();
  expect(journals).toHaveLength(6);
  expect(journals).toEqual(
    expect.arrayContaining([
      january.book,
      january.tax,
      february.book,
      february.tax,
      march.book,
      march.tax
    ])
  );
  const posted = {
    accumulated: -900,
    depreciation: 900,
    "deferred-tax": 150,
    "deferred-tax-expense": 150
  };
  expect(await f.balances()).toEqual(posted);
  expect(await f.run(id)).toEqual({ status: "Posted", lines });
  expect(await f.asset("press")).toEqual({
    status: "Active",
    book: 900,
    tax: 1500
  });
  expect(await f.asset("unregistered")).toEqual({
    status: "Draft",
    book: 0,
    tax: 0
  });

  unwrap(await reverseDepreciationRun(f.ctx, { depreciationRunId: id }));

  expect(await f.balances()).toEqual({
    accumulated: 0,
    depreciation: 0,
    "deferred-tax": 0,
    "deferred-tax-expense": 0
  });
  expect(await f.run(id)).toEqual({ status: "Draft", lines });
  expect(await f.asset("press")).toEqual({
    status: "Active",
    book: 0,
    tax: 0
  });

  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));

  expect(await f.balances()).toEqual(posted);
  expect(await f.asset("press")).toEqual({
    status: "Active",
    book: 900,
    tax: 1500
  });
});

test("an asset is never taken below its residual value", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, {
    // 1,000 less 10% over 9 months: 100 a month, and 150 left of 900.
    lathe: { cost: 1000, residualPercent: 10, months: 9, accumulated: 750 }
  });

  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-03-31" })
  );
  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));

  expect(await f.run(id)).toEqual({
    status: "Posted",
    lines: [
      ["lathe", "2026-01-31", 100, null],
      ["lathe", "2026-02-28", 50, null]
    ]
  });
  expect(await f.asset("lathe")).toEqual({
    status: "Fully Depreciated",
    book: 900,
    tax: 0
  });

  unwrap(await reverseDepreciationRun(f.ctx, { depreciationRunId: id }));

  expect(await f.asset("lathe")).toEqual({
    status: "Active",
    book: 750,
    tax: 0
  });
});

test("the next run is for the month after the last, and no run is for one before it", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, { press: PRESS });
  const march = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-03-31" })
  );
  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: march.id }));

  const april = unwrap(await createDepreciationRun(f.ctx, {}));
  expect(await f.run(april.id)).toEqual({
    status: "Draft",
    lines: [["press", "2026-04-30", 300, null]]
  });

  // A month with a run, two before it, and one that has not started.
  for (const periodEnd of [
    "2026-04-30",
    "2026-03-31",
    "2026-02-28",
    "2999-01-31"
  ]) {
    const refused = await createDepreciationRun(f.ctx, { periodEnd });
    expect(refused, periodEnd).toBeRefused({ category: "rule" });
  }

  // April builds on March: it is reversed first.
  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: april.id }));
  const refused = await reverseDepreciationRun(f.ctx, {
    depreciationRunId: march.id
  });
  expect(refused).toBeRefused({ category: "rule" });
  expect((await f.asset("press")).book).toBe(1200);
});

test("a Draft whose assets changed is refused until it is recalculated", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, { press: PRESS });
  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-01-31" })
  );
  await db
    .updateTable("fixedAsset")
    .set({ usefulLifeMonths: 27 })
    .where("id", "=", f.assetId("press"))
    .where("companyId", "=", f.companyId)
    .execute();

  const stale = await postDepreciationRun(f.ctx, { depreciationRunId: id });
  expect(stale).toBeRefused({ category: "conflict" });
  expect(await f.journals()).toEqual([]);

  expect(
    unwrap(await recalculateDepreciationRun(f.ctx, { depreciationRunId: id }))
  ).toMatchObject({ lineCount: 1, changed: true, deleted: false });
  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));
  // 10,800 over 27 months.
  expect(await f.balances()).toEqual({ accumulated: -400, depreciation: 400 });
});

test("a run posts once, and never for another company", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, { press: PRESS });
  const other = await createRegister(db, client, { press: PRESS });
  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-01-31" })
  );

  const foreign = await postDepreciationRun(other.ctx, {
    depreciationRunId: id
  });
  expect(foreign).toBeRefused({ category: "notFound" });
  expect((await f.run(id)).status).toBe("Draft");

  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));
  const again = await postDepreciationRun(f.ctx, { depreciationRunId: id });
  expect(again).toBeRefused({ category: "conflict" });
  expect(await f.balances()).toEqual({ accumulated: -300, depreciation: 300 });
});

// 12,000 over 40 months: 300 a month.
const LATHE = { cost: 12000, months: 40, inService: null };

test("an asset bought but not in service does not depreciate; placed in service, it depreciates from that month", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, { lathe: LATHE });

  // Nothing to depreciate is no run at all.
  expect(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-03-31" })
  ).toBeRefused({ category: "rule" });

  const placed = {
    fixedAssetId: f.assetId("lathe"),
    inServiceDate: "2026-02-20"
  };
  expect(unwrap(await placeFixedAssetInService(f.ctx, placed))).toEqual(placed);
  // A retry of the same request changes nothing and succeeds.
  expect(unwrap(await placeFixedAssetInService(f.ctx, placed))).toEqual(placed);
  expect(await f.inService("lathe")).toBe("2026-02-20");

  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-03-31" })
  );
  expect((await f.run(id)).lines).toEqual([
    ["lathe", "2026-02-28", 300, null],
    ["lathe", "2026-03-31", 300, null]
  ]);
});

test("place in service refuses what would lose or double depreciation", async ({
  db,
  client
}) => {
  const f = await createRegister(db, client, {
    press: PRESS,
    lathe: LATHE,
    draft: { ...LATHE, status: "Draft" }
  });
  const place = (key: string, inServiceDate: string) =>
    placeFixedAssetInService(f.ctx, {
      fixedAssetId: f.assetId(key),
      inServiceDate
    });

  expect(await place("lathe", "2999-01-01")).toBeRefused({
    category: "validation"
  });
  // Acquired 2026-01-15.
  expect(await place("lathe", "2026-01-14")).toBeRefused({
    category: "validation"
  });
  expect(await place("draft", "2026-02-20")).toBeRefused({ category: "rule" });
  expect(await place("press", "2026-02-20")).toBeRefused({ category: "rule" });
  expect(await place("missing", "2026-02-20")).toBeRefused({
    category: "notFound"
  });

  // A Draft run for February was calculated without the lathe.
  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-02-28" })
  );
  expect(await place("lathe", "2026-02-20")).toBeRefused({ category: "rule" });
  // Posted, the run never goes back for February.
  unwrap(await postDepreciationRun(f.ctx, { depreciationRunId: id }));
  expect(await place("lathe", "2026-02-28")).toBeRefused({ category: "rule" });
  expect(await f.inService("lathe")).toBe(null);

  unwrap(await place("lathe", "2026-03-01"));
  expect(await f.inService("lathe")).toBe("2026-03-01");
});

test("place in service waits for a run post in flight and is refused by what it committed", async ({
  db,
  client,
  connect
}) => {
  const f = await createRegister(db, client, { press: PRESS, lathe: LATHE });
  const { id } = unwrap(
    await createDepreciationRun(f.ctx, { periodEnd: "2026-02-28" })
  );
  const poster = await connect();
  // The poster's one connection is held by its transaction.
  const monitor = await connect();
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  // What a post does to its run: lock it, then mark it Posted.
  const posting = poster.transaction().execute(async (trx) => {
    await trx
      .selectFrom("depreciationRun")
      .select("id")
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    locked.resolve();
    await release.promise;
    await trx
      .updateTable("depreciationRun")
      .set({ status: "Posted" })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  await locked.promise;

  let settled = false;
  const placing = placeFixedAssetInService(f.ctx, {
    fixedAssetId: f.assetId("lathe"),
    inServiceDate: "2026-02-20"
  }).finally(() => {
    settled = true;
  });
  await vi.waitUntil(
    async () => {
      const { rows } = await sql<{ waiting: boolean }>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE cardinality(pg_blocking_pids(pid)) > 0
            AND query ILIKE '%depreciationRun%'
        ) AS waiting
      `.execute(monitor);
      return rows[0]?.waiting;
    },
    { timeout: 15_000, interval: 20 }
  );
  expect(settled).toBe(false);

  release.resolve();
  await posting;
  const refused = await placing;
  expect(refused).toBeRefused({
    category: "rule",
    message: expect.stringContaining("is posted")
  });
  expect(await f.inService("lathe")).toBe(null);
});
