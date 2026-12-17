// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { MoveRefusedError } from "@carbon/database/lifecycle";
import {
  deleteRows,
  insertRows,
  isNull,
  neq,
  selectRow,
  selectRows,
  updateRows,
  updateRowsById
} from "@carbon/database/rows";
import { testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("selectRows returns rows the way PostgREST does, with embeds", async ({
  connect
}) => {
  const db = await connect();
  const prefix = testId();
  const ids = [`${prefix}-a`, `${prefix}-b`];
  await db
    .insertInto("companyGroup")
    .values({ id: `${prefix}-group`, name: prefix, createdBy: "system" })
    .execute();
  await db
    .insertInto("company")
    .values(
      ids.map((id) => ({
        id,
        name: id,
        companyGroupId: `${prefix}-group`,
        baseCurrencyCode: "USD",
        timezone: "UTC"
      }))
    )
    .execute();
  // One has a location, the other none.
  await db
    .insertInto("location")
    .values({
      id: `${prefix}-location`,
      name: "Headquarters",
      addressLine1: "1 Main St",
      city: "Boston",
      postalCode: "02110",
      timezone: "UTC",
      companyId: ids[0]!,
      createdBy: "system"
    })
    .execute();

  type Row = Record<string, unknown> & { id: string; location: Row[] };
  const rows = await selectRows<"company", Row>(
    db,
    "company",
    { id: ids },
    {
      orderBy: ["id"],
      embed: { location: { table: "location", on: "companyId" } }
    }
  );

  expect(rows.map((row) => row.id)).toEqual(ids);
  for (const row of rows) {
    expect(row.location.map((l) => l.id)).toEqual(
      row.id === ids[0] ? [`${prefix}-location`] : []
    );
    // A timestamp is a string, never a Date cut to the millisecond.
    for (const record of [row, ...row.location]) {
      for (const [column, value] of Object.entries(record)) {
        if (column.endsWith("At") && value !== null) {
          expect(typeof value, column).toBe("string");
        }
      }
    }
  }

  expect(await selectRow(db, "company", { id: ids[0]! })).toMatchObject({
    id: ids[0]
  });
  expect(await selectRows(db, "company", { id: [] })).toEqual([]);
  // A missing value matches nothing, as PostgREST's eq does; only isNull
  // asks for the rows where the column is empty.
  expect(await selectRows(db, "company", { id: null })).toEqual([]);
  expect(await selectRows(db, "company", { id: isNull })).toEqual([]);
  const named = await selectRows(
    db,
    "company",
    { id: ids },
    { columns: ["id"] }
  );
  expect(named.map((row) => Object.keys(row))).toEqual(ids.map(() => ["id"]));
  expect(await selectRow(db, "company", { id: "no-such-company" })).toBe(
    undefined
  );
});

test("insertRows / updateRows / deleteRows cast a JSON body the way PostgREST does", async ({
  connect
}) => {
  const db = await connect();
  const rollback = new Error("rollback");
  await db
    .transaction()
    .execute(async (trx) => {
      // Other test files delete the companies they made while this runs.
      // The lock keeps the borrowed company until the rollback, and
      // `skipLocked` passes over one that is being deleted.
      const { id: companyId } = await trx
        .selectFrom("company")
        .select("id")
        .limit(1)
        .forKeyShare()
        .skipLocked()
        .executeTakeFirstOrThrow();
      // The system user, not a member: a database with no users has no
      // member row.
      const owner = { companyId, userId: "system" };
      const attributes = { "Receipt Line": "rl_1", Tags: ["a", "b"] };
      const inserted = await insertRows(trx, "trackedEntity", {
        quantity: 2.5,
        sourceDocument: "Item",
        sourceDocumentId: "doc_rows_test",
        attributes,
        companyId: owner.companyId,
        createdBy: owner.userId
      });
      const row = inserted.data[0]!;
      // A jsonb array stays an array; the defaults fill what was left out.
      expect(row.attributes).toEqual(attributes);
      expect(row.quantity).toBe(2.5);
      expect(row.status).toBe("Available");
      expect(typeof row.createdAt).toBe("string");

      await updateRows(
        trx,
        "trackedEntity",
        { quantity: 4, readableId: null, expirationDate: undefined },
        {
          id: row.id,
          companyId: owner.companyId,
          status: neq("Consumed")
        }
      );
      const updated = await selectRow(trx, "trackedEntity", { id: row.id });
      expect(updated?.quantity).toBe(4);
      expect(updated?.readableId).toBeNull();

      // Several rows: a key one row lacks is NULL for it, not its default.
      const pair = await insertRows(trx, "trackedEntity", [
        {
          quantity: 1,
          sourceDocument: "Item",
          sourceDocumentId: "doc_rows_test",
          companyId: owner.companyId,
          createdBy: owner.userId,
          readableId: "R-1"
        },
        {
          quantity: 1,
          sourceDocument: "Item",
          sourceDocumentId: "doc_rows_test",
          companyId: owner.companyId,
          createdBy: owner.userId
        }
      ]);
      expect(pair.data.map((r) => r.readableId).sort()).toEqual(["R-1", null]);

      await deleteRows(trx, "trackedEntity", {
        sourceDocumentId: "doc_rows_test",
        companyId: owner.companyId
      });
      expect(
        await selectRows(trx, "trackedEntity", {
          sourceDocumentId: "doc_rows_test"
        })
      ).toEqual([]);
      throw rollback;
    })
    .catch((error) => {
      if (error !== rollback) throw error;
    });
});

test("a filter value shaped like a comparison is a value, not SQL", async ({
  transaction: { db }
}) => {
  // One snapshot, holding a company of its own: other tests create and
  // delete companies meanwhile.
  await sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`.execute(db);
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  await db
    .insertInto("company")
    .values({
      id: testId(),
      name: "Rows",
      baseCurrencyCode: "USD"
    })
    .execute();
  const everyone = await selectRows(db, "company", {});
  // If the object's `op` reached the statement this would match every row.
  const lookalike = { op: "= name OR TRUE --", value: "x" } as never;
  expect(await selectRows(db, "company", { name: lookalike })).toEqual([]);
  expect(
    (await selectRows(db, "company", { id: neq("no-such-company") })).length
  ).toBe(everyone.length);
});

test("updateRowsById handed a machine moves the rows it allows, checks each move of a row in order, and refuses with the row's state", async ({
  connect
}) => {
  const db = await connect();
  const prefix = testId();
  const companyId = `${prefix}-company`;
  await db
    .insertInto("companyGroup")
    .values({ id: `${prefix}-group`, name: prefix, createdBy: "system" })
    .execute();
  await db
    .insertInto("company")
    .values({
      id: companyId,
      name: prefix,
      companyGroupId: `${prefix}-group`,
      baseCurrencyCode: "USD",
      timezone: "UTC"
    })
    .execute();
  const location = (name: string) => ({
    id: `${prefix}-${name}`,
    name,
    addressLine1: "1 Main St",
    city: "Boston",
    postalCode: "02110",
    timezone: "UTC",
    companyId,
    createdBy: "system"
  });
  await db
    .insertInto("location")
    .values([location("Open"), location("Closed"), location("Ready")])
    .execute();
  // A stand-in machine on `name`: Open and Ready may move to Shipped, and
  // Shipped to Delivered. Closed is final.
  const moves: Record<string, string[]> = {
    Open: ["Shipped"],
    Ready: ["Shipped"],
    Shipped: ["Delivered"],
    Closed: []
  };
  const can = (from: string, to: string) =>
    from === to || (moves[from] ?? []).includes(to);
  const machine = {
    column: "name",
    can,
    from: (to: string) => Object.keys(moves).filter((from) => can(from, to)),
    refusal: (current: string | null, to: string) =>
      `A ${current ?? "changed"} row cannot move to ${to}`
  };
  const names = async () =>
    (
      await db
        .selectFrom("location")
        .select(["id", "name"])
        .where("companyId", "=", companyId)
        .orderBy("id")
        .execute()
    ).map((row) => row.name);

  await updateRowsById(
    db,
    "location",
    companyId,
    [{ id: `${prefix}-Open`, data: { name: "Shipped", city: "Austin" } }],
    machine
  );
  expect(await names()).toEqual(["Closed", "Shipped", "Ready"]);

  const refused = updateRowsById(
    db,
    "location",
    companyId,
    [{ id: `${prefix}-Closed`, data: { name: "Shipped", city: "Austin" } }],
    machine
  );
  await expect(refused).rejects.toBeInstanceOf(MoveRefusedError);
  await expect(refused).rejects.toMatchObject({
    status: 422,
    message: "A Closed row cannot move to Shipped"
  });
  expect(await names()).toEqual(["Closed", "Shipped", "Ready"]);

  // Ready → Shipped → Delivered in one call: each step is a move, though
  // Ready → Delivered alone is not.
  await updateRowsById(
    db,
    "location",
    companyId,
    [
      { id: `${prefix}-Ready`, data: { name: "Shipped" } },
      { id: `${prefix}-Ready`, data: { name: "Delivered" } }
    ],
    machine
  );
  expect(await names()).toEqual(["Closed", "Shipped", "Delivered"]);

  await expect(
    updateRowsById(
      db,
      "location",
      companyId,
      [
        { id: `${prefix}-Open`, data: { name: "Delivered" } },
        { id: `${prefix}-Open`, data: { name: "Open" } }
      ],
      machine
    )
  ).rejects.toMatchObject({
    message: "A Delivered row cannot move to Open"
  });

  await expect(
    updateRowsById(
      db,
      "location",
      companyId,
      [{ id: `${prefix}-Missing`, data: { name: "Shipped" } }],
      machine
    )
  ).rejects.toThrow(`location: no row for ${prefix}-Missing`);
  expect(await names()).toEqual(["Closed", "Shipped", "Delivered"]);
});
