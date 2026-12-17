// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { seedBatch } from "@tests/helpers/company";
import { batchedTransaction, type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql, type Transaction } from "kysely";
import { describe } from "vitest";

type Scratch = {
  scratch: { id: number; name: string | null; tags: string[]; doc: unknown };
};

/** Runs `fn` on a temporary table that its transaction drops. */
const withScratch = <T>(
  db: Db,
  fn: (trx: Transaction<KyselyDatabase & Scratch>) => Promise<T>
) =>
  batchedTransaction(db, [], async (trx) => {
    await sql`CREATE TEMP TABLE scratch (id int, name text, tags text[], doc jsonb) ON COMMIT DROP`.execute(
      trx
    );
    return fn(trx.withTables<Scratch>());
  });

describe("batchedTransaction", () => {
  test("a read sees every write before it, each value as node-postgres sends it", async ({
    db
  }) => {
    const rows = await withScratch(db, async (trx) => {
      await trx
        .insertInto("scratch")
        .values([
          {
            id: 1,
            name: "it's a \\ that costs $2",
            tags: ["a", "b c", "d,e"],
            doc: { quote: "'$1'", nested: [1, null] }
          },
          { id: 2, name: null, tags: [], doc: null }
        ])
        .execute();
      return trx.selectFrom("scratch").selectAll().orderBy("id").execute();
    });

    expect(rows).toEqual([
      {
        id: 1,
        name: "it's a \\ that costs $2",
        tags: ["a", "b c", "d,e"],
        doc: { quote: "'$1'", nested: [1, null] }
      },
      { id: 2, name: null, tags: [], doc: null }
    ]);
  });

  test("a $1 inside a quoted literal of a statement stays as written", async ({
    db
  }) => {
    const rows = await withScratch(db, async (trx) => {
      await trx
        .insertInto("scratch")
        .expression(
          sql`SELECT ${3}, '$1 and $$ stay', ARRAY[$tag$$1$tag$], NULL::jsonb /* $1 */`
        )
        .execute();
      return trx.selectFrom("scratch").select(["id", "name", "tags"]).execute();
    });

    expect(rows).toEqual([{ id: 3, name: "$1 and $$ stay", tags: ["$1"] }]);
  });

  test("a write's promise resolves before it runs, and its failure fails the whole transaction", async ({
    company
  }) => {
    const fresh = `${company.prefix}-customer-fresh`;
    let resolved = false;

    await expect(
      seedBatch(company, async (trx) => {
        await trx
          .insertInto("customer")
          .values({ id: fresh, name: "fresh", companyId: company.companyId })
          .execute();
        await trx
          .insertInto("customer")
          .values({
            id: company.customerId,
            name: "again",
            companyId: company.companyId
          })
          .execute();
        resolved = true;
      })
    ).rejects.toThrow("already exists");

    expect(resolved).toBe(true);
    expect(
      await company.db
        .selectFrom("customer")
        .select("id")
        .where("id", "=", fresh)
        .execute()
    ).toEqual([]);
  });
});
