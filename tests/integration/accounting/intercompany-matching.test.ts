// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Matching pairs the seller's and the buyer's side of one intercompany trade.
// Each side then names the other's journal line, which eliminations read.

import { insertCompany, newCompany, seed, USER } from "@tests/helpers/company";
import { type Db, withoutTriggers } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { testContext } from "@tests/helpers/test-context";
import { runIntercompanyMatching } from "~/modules/accounting/accounting.server";

/** A group of two companies that trade with each other, and an employee of
 *  both who may match the seller's trades. */
async function createGroup(db: Db) {
  const seller = newCompany<"control">();
  const buyer = newCompany<"control">();
  const { groupId } = seller;
  await seed({ db }, async (trx) => {
    for (const company of [seller, buyer]) {
      await insertCompany(trx, company, {
        accounts: { control: "Asset" },
        cutover: "2026-01-01"
      });
    }
    await trx
      .updateTable("company")
      .set({ companyGroupId: groupId })
      .where("id", "=", buyer.companyId)
      .execute();
  });
  const { client, userId } = await employeeSession(
    { db, companyId: seller.companyId, groupId },
    [{ module: "Accounting", page: "accounting.intercompany", level: "Full" }]
  );
  // Matching reads the settings of every company of the group.
  await withoutTriggers(db, (trx) =>
    trx
      .insertInto("userToCompany")
      .values({ userId, companyId: buyer.companyId, role: "employee" })
      .execute()
  );
  return {
    groupId,
    seller,
    buyer,
    ctx: testContext({
      actor: { type: "system", onBehalfOf: userId },
      company: { id: seller.companyId, groupId },
      caller: client
    })
  };
}

type Group = Awaited<ReturnType<typeof createGroup>>;

/** One side of a trade, as posting an intercompany invoice records it.
 *  `key` names its journal line. */
async function record(
  db: Db,
  group: Group,
  side: "seller" | "buyer",
  key: string,
  { amount = 100, currencyCode = "USD" } = {}
) {
  const source = group[side];
  const target = group[side === "seller" ? "buyer" : "seller"];
  const journalLineId = `${source.prefix}-${key}`;
  await seed({ db }, async (trx) => {
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: key,
        postingDate: "2026-09-01",
        status: "Draft",
        companyId: source.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values({
        id: journalLineId,
        journalId: journal.id,
        accountId: source.account("control"),
        amount,
        journalLineReference: key,
        companyId: source.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("intercompanyTransaction")
      .values({
        companyGroupId: group.groupId,
        sourceCompanyId: source.companyId,
        targetCompanyId: target.companyId,
        sourceJournalLineId: journalLineId,
        amount,
        currencyCode
      })
      .execute();
  });
  return journalLineId;
}

/** Each side's journal line, its status, and the other side's it names. */
async function tradesOf(db: Db, group: Group) {
  const rows = await db
    .selectFrom("intercompanyTransaction")
    .select(["sourceJournalLineId", "status", "targetJournalLineId"])
    .where("companyGroupId", "=", group.groupId)
    .execute();
  return new Map(
    rows.map((row) => [
      row.sourceJournalLineId,
      [row.status, row.targetJournalLineId]
    ])
  );
}

test("the two sides of a trade are matched, each to the other's journal line, once", async ({
  db
}) => {
  const group = await createGroup(db);
  // Compared at full precision, not to the cent.
  const sale = await record(db, group, "seller", "sale", { amount: 300.015 });
  const purchase = await record(db, group, "buyer", "purchase", {
    amount: 300.015
  });

  const result = await runIntercompanyMatching(group.ctx, {});

  expect(result.error).toBeNull();
  const matched = new Map([
    [sale, ["Matched", purchase]],
    [purchase, ["Matched", sale]]
  ]);
  expect(await tradesOf(db, group)).toEqual(matched);

  // A later trade of the same amount is not taken for the matched one.
  const later = await record(db, group, "seller", "later", {
    amount: 300.015
  });
  const again = await runIntercompanyMatching(group.ctx, {});
  expect(again.error).toBeNull();
  expect(await tradesOf(db, group)).toEqual(
    new Map([...matched, [later, ["Unmatched", null]]])
  );
});

test.for([
  ["another amount", { amount: 100.01 }],
  ["another currency", { currencyCode: "EUR" }]
] as const)(
  "a trade recorded in %s is not matched",
  async ([, purchase], { db }) => {
    const group = await createGroup(db);
    const lines = [
      await record(db, group, "seller", "sale"),
      await record(db, group, "buyer", "purchase", purchase)
    ];

    const result = await runIntercompanyMatching(group.ctx, {});

    expect(result.error).toBeNull();
    expect(await tradesOf(db, group)).toEqual(
      new Map(lines.map((line) => [line, ["Unmatched", null]]))
    );
  }
);

test("two sales of one amount are matched to one purchase each", async ({
  db
}) => {
  const group = await createGroup(db);
  const sales = [
    await record(db, group, "seller", "sale-1"),
    await record(db, group, "seller", "sale-2")
  ];
  const purchases = [
    await record(db, group, "buyer", "purchase-1"),
    await record(db, group, "buyer", "purchase-2")
  ];

  const result = await runIntercompanyMatching(group.ctx, {});

  expect(result.error).toBeNull();
  const trades = await tradesOf(db, group);
  for (const sale of sales) {
    const [status, purchase] = trades.get(sale)!;
    expect(status).toBe("Matched");
    expect(trades.get(purchase!)).toEqual(["Matched", sale]);
  }
  expect(sales.map((sale) => trades.get(sale)![1]).sort()).toEqual(purchases);
});

test("a purchase is matched to one of two sales of its amount, and the other sale stays open", async ({
  db
}) => {
  const group = await createGroup(db);
  await record(db, group, "seller", "sale-1");
  await record(db, group, "seller", "sale-2");
  await record(db, group, "buyer", "purchase");

  const result = await runIntercompanyMatching(group.ctx, {});

  expect(result.error).toBeNull();
  const statuses = [...(await tradesOf(db, group)).values()].map(
    ([status]) => status
  );
  expect(statuses.sort()).toEqual(["Matched", "Matched", "Unmatched"]);
});

test("another group's trades are neither matched nor matchable from here", async ({
  db
}) => {
  const group = await createGroup(db);
  const other = await createGroup(db);
  const lines = [
    await record(db, other, "seller", "sale"),
    await record(db, other, "buyer", "purchase")
  ];
  const unmatched = new Map(lines.map((line) => [line, ["Unmatched", null]]));

  const own = await runIntercompanyMatching(group.ctx, {});
  expect(own.error).toBeNull();
  expect(await tradesOf(db, other)).toEqual(unmatched);

  // Asked for the other group by someone who works in neither of its companies.
  const foreign = await runIntercompanyMatching(
    testContext({
      actor: { type: "system", onBehalfOf: USER },
      company: { id: other.seller.companyId, groupId: other.groupId },
      caller: group.ctx.asCaller.supabase
    }),
    {}
  );
  expect(foreign.error).toMatchObject({
    category: "rule",
    message: "Insufficient permissions to match intercompany transactions"
  });
  expect(await tradesOf(db, other)).toEqual(unmatched);
});
