// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  deleteRows,
  insertRows,
  isNull,
  neq,
  selectRow,
  selectRows,
  updateRows
} from "@carbon/database/rows";
import { sql } from "kysely";
import { expect } from "vitest";
import {
  connectLocalTestDatabase,
  databaseTest,
  removeTestRows
} from "../fixtures/local-database";

databaseTest(
  "selectRows returns rows the way PostgREST does, with embeds",
  async () => {
    const db = await connectLocalTestDatabase();
    const prefix = `rows-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    try {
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
      expect(named.map((row) => Object.keys(row))).toEqual(
        ids.map(() => ["id"])
      );
      expect(await selectRow(db, "company", { id: "no-such-company" })).toBe(
        undefined
      );
    } finally {
      await removeTestRows(db, async (trx) => {
        await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
        await trx.deleteFrom("company").where("id", "like", `${prefix}-%`).execute();
        await trx
          .deleteFrom("companyGroup")
          .where("id", "=", `${prefix}-group`)
          .execute();
      });
      await db.destroy();
    }
  }
);

databaseTest(
  "insertRows / updateRows / deleteRows cast a JSON body the way PostgREST does",
  async () => {
    const db = await connectLocalTestDatabase();
    const rollback = new Error("rollback");
    try {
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
          expect(pair.data.map((r) => r.readableId).sort()).toEqual([
            "R-1",
            null
          ]);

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
    } finally {
      await db.destroy();
    }
  }
);

databaseTest(
  "a filter value shaped like a comparison is a value, not SQL",
  async () => {
    const db = await connectLocalTestDatabase();
    class Rollback extends Error {}
    try {
      // One snapshot, holding a company of its own: other tests create and
      // delete companies meanwhile.
      await db
        .transaction()
        .setIsolationLevel("repeatable read")
        .execute(async (trx) => {
          await sql`SET LOCAL session_replication_role = replica`.execute(trx);
          await trx
            .insertInto("company")
            .values({
              id: `rows-${crypto.randomUUID()}`,
              name: "Rows",
              baseCurrencyCode: "USD"
            })
            .execute();
          const everyone = await selectRows(trx, "company", {});
          // If the object's `op` reached the statement this would match every row.
          const lookalike = { op: "= name OR TRUE --", value: "x" } as never;
          expect(await selectRows(trx, "company", { name: lookalike })).toEqual(
            []
          );
          expect(
            (await selectRows(trx, "company", { id: neq("no-such-company") }))
              .length
          ).toBe(everyone.length);
          throw new Rollback();
        });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await db.destroy();
    }
  }
);
