// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { chunkArray } from "@carbon/utils";
import { type Kysely, sql } from "kysely";
import { describe, expect } from "vitest";
import {
  dropCompanyTables,
  dropOrphanCompanyTables,
  purgeCompany
} from "@packages/jobs/src/inngest/functions/scheduled/purge-company";
import {
  canSetReplicationRole,
  getCompanyTableCatalog
} from "@packages/jobs/src/inngest/functions/tasks/company-backup";
import {
  alwaysPostFixture,
  type Fixture,
  receiveFromPurchaseOrder,
  stampCutover
} from "./fixtures/always-post";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

/** Rows whose foreign key points at a row that no longer exists, per constraint. */
async function danglingForeignKeys(
  trx: Kysely<KyselyDatabase>
): Promise<Map<string, number>> {
  const fks = await sql<{
    child: string;
    parent: string;
    cc: string[];
    pc: string[];
  }>`
    SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
      array(SELECT attname FROM unnest(c.conkey) WITH ORDINALITY k(n, o)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY o)::text[] AS cc,
      array(SELECT attname FROM unnest(c.confkey) WITH ORDINALITY k(n, o)
        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY o)::text[] AS pc
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'`.execute(trx);

  // One statement per batch: a query per constraint is thousands of trips.
  const counts = new Map<string, number>();
  for (const batch of chunkArray(fks.rows, 200)) {
    const perConstraint = batch.map((fk) => {
      const notNull = sql.join(
        fk.cc.map((c) => sql`x.${sql.id(c)} IS NOT NULL`),
        sql` AND `
      );
      const match = sql.join(
        fk.cc.map((c, i) => sql`p.${sql.id(fk.pc[i]!)} = x.${sql.id(c)}`),
        sql` AND `
      );
      const key = `${fk.child}(${fk.cc}) -> ${fk.parent}`;
      return sql`SELECT ${sql.lit(key)} AS key, count(*)::int AS n FROM ${sql.raw(fk.child)} x
        WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${sql.raw(fk.parent)} p WHERE ${match})`;
    });
    const { rows } = await sql<{ key: string; n: number }>`
      SELECT * FROM (${sql.join(perConstraint, sql` UNION ALL `)}) counted
      WHERE n > 0`.execute(trx);
    for (const { key, n } of rows) counts.set(key, n);
  }
  return counts;
}

/** A company with a Posted journal, which a plain cascade cannot delete. */
async function postedCompany(): Promise<Fixture> {
  const f = await alwaysPostFixture();
  await stampCutover(f);
  await receiveFromPurchaseOrder(f);
  // A system account, which only a wipe in replica mode deletes.
  await f.db
    .updateTable("account")
    .set({ isSystem: true })
    .where("id", "=", f.account("bank"))
    .execute();
  return f;
}

const postedJournals = (db: Kysely<KyselyDatabase>, companyId: string) =>
  db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", companyId)
    .where("status", "=", "Posted")
    .execute();

describe("purgeCompany (Postgres)", () => {
  databaseTest(
    "deletes a company, posted journals included, leaving no dangling rows and no other company's",
    async () => {
      const f = await postedCompany();
      const other = await postedCompany();
      try {
        const replica = await canSetReplicationRole(f.db);
        expect(replica).toBe(true);
        const catalog = await getCompanyTableCatalog(f.db);
        const others = await postedJournals(f.db, other.companyId);
        expect(others).not.toEqual([]);
        expect(await postedJournals(f.db, f.companyId)).not.toEqual([]);

        await inRolledBackTransaction(async ({ db }) => {
          // Every read sees the database as it is now: no other test's commit
          // can add or remove a dangling row between the two counts.
          await sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`.execute(
            db
          );
          const before = await danglingForeignKeys(db);
          await db
            .transaction()
            .execute((trx) =>
              purgeCompany(trx, catalog, f.companyId, { replica })
            );

          const left = await db
            .selectFrom("company")
            .select("id")
            .where("id", "in", [f.companyId, other.companyId])
            .execute();
          expect(left).toEqual([{ id: other.companyId }]);
          const groups = await db
            .selectFrom("companyGroup")
            .select("id")
            .where("id", "in", [f.groupId, other.groupId])
            .execute();
          expect(groups).toEqual([{ id: other.groupId }]);
          expect(await postedJournals(db, other.companyId)).toEqual(others);

          await dropCompanyTables(db, f.companyId);
          const tables = await sql<{ search: string | null }>`
          SELECT to_regclass(${`public."searchIndex_${f.companyId}"`})::text AS search`.execute(
            db
          );
          expect(tables.rows[0]!.search).toBeNull();

          const after = await danglingForeignKeys(db);
          const added = [...after].filter(
            ([key, n]) => n > (before.get(key) ?? 0)
          );
          expect(added).toEqual([]);
        });
      } finally {
        await f.cleanup();
        await other.cleanup();
      }
    }
  );

  databaseTest(
    "drops a company table whose company is gone, and no other",
    () =>
      inRolledBackTransaction(async ({ db }) => {
        const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
        const orphan = `searchIndex_purgetest${run}`;
        // Shares the prefix, but the rest is not a company id: never dropped.
        const staging = `searchIndex_staging_${run}`;
        const company = await db
          .insertInto("company")
          .values({
            id: `purgelive${run}`,
            name: "Purge live",
            baseCurrencyCode: "USD"
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        for (const name of [orphan, staging]) {
          await sql`CREATE TABLE public.${sql.id(name)} (id text)`.execute(db);
        }
        await sql`CREATE TABLE IF NOT EXISTS public.${sql.id(`searchIndex_${company.id}`)} (id text)`.execute(
          db
        );

        const dropped = await dropOrphanCompanyTables(db, 10_000);

        expect(dropped).toContain(orphan);
        expect(dropped).not.toContain(staging);
        const live = await sql<{ name: string }>`
        SELECT 'searchIndex_' || id AS name FROM "company"`.execute(db);
        expect(live.rows).toContainEqual({ name: `searchIndex_${company.id}` });
        for (const { name } of live.rows) expect(dropped).not.toContain(name);
        const left = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM pg_class c
        JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = 'public' AND c.relname = ANY(${dropped})`.execute(
          db
        );
        expect(left.rows[0]!.n).toBe(0);
      })
  );
});
